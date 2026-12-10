// WASAPI process loopback. No injection, drivers, or modifications to other apps.
#include <windows.h>
#include <audioclient.h>
#if __has_include(<audioclientactivationparams.h>)
#include <audioclientactivationparams.h>
#else
// ABI declarations from the Windows SDK audioclientactivationparams.h.
// MinGW does not yet ship this header; the OS still supplies the actual API.
#define VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK L"VAD\\Process_Loopback"
enum PROCESS_LOOPBACK_MODE { PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE };
struct AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS { DWORD TargetProcessId; PROCESS_LOOPBACK_MODE ProcessLoopbackMode; };
enum AUDIOCLIENT_ACTIVATION_TYPE { AUDIOCLIENT_ACTIVATION_TYPE_DEFAULT, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK };
struct AUDIOCLIENT_ACTIVATION_PARAMS { AUDIOCLIENT_ACTIVATION_TYPE ActivationType; union { AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams; }; };
static_assert(sizeof(AUDIOCLIENT_ACTIVATION_PARAMS) == 12, "Windows SDK activation ABI");
#endif
#include <mmdeviceapi.h>
#include <avrt.h>
#include <tlhelp32.h>
#include <dwmapi.h>
#include <wrl/client.h>
#include <atomic>
#include <io.h>
#include <fcntl.h>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <cmath>
#ifndef WAVE_FORMAT_IEEE_FLOAT
#define WAVE_FORMAT_IEEE_FLOAT 0x0003
#endif
using Microsoft::WRL::ComPtr;
class Activation final : public IActivateAudioInterfaceCompletionHandler, public IAgileObject {
    std::atomic<ULONG> references{1};
    ComPtr<IUnknown> marshaler;
public:
    HANDLE done = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    HRESULT result = E_PENDING;
    ComPtr<IAudioClient> client;
    Activation() { CoCreateFreeThreadedMarshaler(static_cast<IActivateAudioInterfaceCompletionHandler*>(this), &marshaler); }
    ~Activation() { if (done) CloseHandle(done); }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (iid == __uuidof(IUnknown) || iid == __uuidof(IActivateAudioInterfaceCompletionHandler)) {
            *out = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
            AddRef();
            return S_OK;
        }
        if (iid == __uuidof(IAgileObject)) {
            *out = static_cast<IAgileObject*>(this);
            AddRef();
            return S_OK;
        }
        if (iid == __uuidof(IMarshal) && marshaler) return marshaler->QueryInterface(iid, out);
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++references; }
    ULONG STDMETHODCALLTYPE Release() override {
        const ULONG count = --references;
        if (!count) delete this;
        return count;
    }
    HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
        ComPtr<IUnknown> unknown;
        HRESULT activationResult = E_FAIL;
        result = operation->GetActivateResult(&activationResult, &unknown);
        if (SUCCEEDED(result)) result = activationResult;
        if (SUCCEEDED(result)) result = unknown.As(&client);
        SetEvent(done);
        return S_OK;
    }
};
static int fail(const char* stage, HRESULT hr, int code) {
    std::fprintf(stderr, "ERROR stage=%s HRESULT=0x%08lx\n", stage, static_cast<unsigned long>(hr));
    std::fflush(stderr);
    return code;
}
// Coordinates are compared against what Chromium's display capture reports,
// and that is physical pixels. Without this the process is DPI-unaware and
// Windows silently scales every rectangle it hands out — the crop would be
// wrong on exactly the machines that use display scaling.
static void enablePerMonitorDpiAwareness() {
    using SetContextFn = BOOL (WINAPI*)(DPI_AWARENESS_CONTEXT);
    auto setContext = reinterpret_cast<SetContextFn>(
        GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetProcessDpiAwarenessContext"));
    if (setContext) setContext(reinterpret_cast<DPI_AWARENESS_CONTEXT>(static_cast<INT_PTR>(-4)));
}

// QUNS_RUNNING_D3D_FULL_SCREEN: a D3D app holds the display outside the
// compositor. Resolved at runtime because MinGW's shlobj.h predates the API and
// the export is what matters, not the header.
static bool d3dAppInExclusiveFullscreen() {
    using QueryFn = HRESULT (WINAPI*)(int*);
    static QueryFn query = reinterpret_cast<QueryFn>(
        GetProcAddress(LoadLibraryW(L"shell32.dll"), "SHQueryUserNotificationState"));
    if (!query) return false;
    int state = 1; // QUNS_NOT_PRESENT
    return SUCCEEDED(query(&state)) && state == 3;
}

static std::string wideToUtf8(const wchar_t* value, int length) {
    if (!value || length <= 0) return {};
    const int bytes = WideCharToMultiByte(CP_UTF8, 0, value, length, nullptr, 0, nullptr, nullptr);
    if (bytes <= 0) return {};
    std::string result(static_cast<size_t>(bytes), '\0');
    if (WideCharToMultiByte(CP_UTF8, 0, value, length, result.data(), bytes, nullptr, nullptr) != bytes) return {};
    return result;
}

// Resolve the owning executable only for the one-shot geometry request. The
// 100 ms geometry watcher reports rectangles repeatedly and should not reopen
// a process handle on every tick.
static std::string windowProcessName(HWND hwnd) {
    DWORD pid = 0;
    if (!GetWindowThreadProcessId(hwnd, &pid) || pid == 0) return {};
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return {};
    wchar_t path[32768]{};
    DWORD size = static_cast<DWORD>(sizeof(path) / sizeof(path[0]));
    std::string result;
    if (QueryFullProcessImageNameW(process, 0, path, &size)) {
        const wchar_t* base = path;
        for (DWORD i = 0; i < size; ++i) {
            if (path[i] == L'\\' || path[i] == L'/') base = path + i + 1;
        }
        const int baseLength = static_cast<int>(path + size - base);
        result = wideToUtf8(base, baseLength);
    }
    CloseHandle(process);
    return result;
}

static std::string jsonEscape(const std::string& value) {
    static const char hex[] = "0123456789abcdef";
    std::string escaped;
    escaped.reserve(value.size());
    for (unsigned char ch : value) {
        switch (ch) {
        case '"': escaped += "\\\""; break;
        case '\\': escaped += "\\\\"; break;
        case '\b': escaped += "\\b"; break;
        case '\f': escaped += "\\f"; break;
        case '\n': escaped += "\\n"; break;
        case '\r': escaped += "\\r"; break;
        case '\t': escaped += "\\t"; break;
        default:
            if (ch < 0x20) {
                escaped += "\\u00";
                escaped += hex[(ch >> 4) & 0x0f];
                escaped += hex[ch & 0x0f];
            } else {
                escaped += static_cast<char>(ch);
            }
        }
    }
    return escaped;
}

// Chromium-based browsers render audio in a process other than the one that
// owns the window (utility/renderer children of the same executable). Chromium's
// own window capture (desktop_capture_devices_util_win.cc) therefore walks from
// the window's pid up to the oldest ancestor running the same executable and
// captures that tree. This is the same walk.
struct ProcessEntry {
    DWORD parent = 0;
    std::wstring exe;
};
using ProcessTable = std::unordered_map<DWORD, ProcessEntry>;

static ProcessTable snapshotProcesses() {
    ProcessTable table;
    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return table;
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot, &entry)) {
        do {
            table[entry.th32ProcessID] = ProcessEntry{entry.th32ParentProcessID, entry.szExeFile};
        } while (Process32NextW(snapshot, &entry));
    }
    CloseHandle(snapshot);
    return table;
}

// Creation time as a 64-bit FILETIME, or false when the process cannot be opened.
static bool processCreationTime(DWORD pid, ULONGLONG* created) {
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return false;
    FILETIME creation{}, exitTime{}, kernel{}, user{};
    const bool ok = GetProcessTimes(process, &creation, &exitTime, &kernel, &user) != FALSE;
    CloseHandle(process);
    if (!ok) return false;
    *created = (static_cast<ULONGLONG>(creation.dwHighDateTime) << 32) | creation.dwLowDateTime;
    return true;
}

// Walk to the parent while it runs the same executable (case-insensitive) and
// was created before the child; the creation-time check rejects a parent pid
// that Windows has since reused for an unrelated process. Stops on a cycle (hop
// cap) or when a creation time is unavailable. `creationOf` is injectable so the
// logic can be exercised without real processes.
template <typename CreationFn>
static DWORD resolveSameExecutableRoot(DWORD pid, const ProcessTable& table, CreationFn creationOf) {
    constexpr int maxHops = 64;
    DWORD current = pid;
    auto currentIt = table.find(current);
    if (currentIt == table.end()) return pid;
    ULONGLONG currentCreated = 0;
    if (!creationOf(current, &currentCreated)) return pid;
    for (int hop = 0; hop < maxHops; ++hop) {
        const DWORD parent = currentIt->second.parent;
        if (!parent || parent == current) break;
        auto parentIt = table.find(parent);
        if (parentIt == table.end()) break;
        if (_wcsicmp(parentIt->second.exe.c_str(), currentIt->second.exe.c_str()) != 0) break;
        ULONGLONG parentCreated = 0;
        if (!creationOf(parent, &parentCreated)) break;
        if (parentCreated >= currentCreated) break;
        current = parent;
        currentIt = parentIt;
        currentCreated = parentCreated;
    }
    return current;
}

static DWORD resolveCaptureRootPid(DWORD pid) {
    return resolveSameExecutableRoot(pid, snapshotProcesses(), processCreationTime);
}

// Cumulative capture counters, reported as one STATS line. Discontinuities and
// timestamp errors are how glitches show up on the WASAPI side; idle waits are
// wake-ups that timed out with nothing queued (a quiet source, or a stalled one).
struct CaptureStats {
    unsigned long long frames = 0;
    unsigned long long discontinuities = 0;
    unsigned long long timestampErrors = 0;
    unsigned long long idleWaits = 0;
    // Float capture only: frames whose samples went past full scale (each one a
    // hard clip in a 16-bit capture) and frames the limiter turned down.
    unsigned long long overFrames = 0;
    unsigned long long limitedFrames = 0;
};

static void printStats(const CaptureStats& stats, unsigned long long seconds) {
    std::fprintf(stderr, "STATS frames=%llu discontinuities=%llu timestamp_errors=%llu idle_waits=%llu seconds=%llu over_full_scale=%llu limited=%llu\n",
        stats.frames, stats.discontinuities, stats.timestampErrors, stats.idleWaits, seconds, stats.overFrames, stats.limitedFrames);
    std::fflush(stderr);
}

// Look-ahead peak limiter for interleaved stereo float, 48 kHz.
//
// The Windows engine mixes in float, and a loud game (explosions, gunfire)
// renders samples past full scale. Asking WASAPI for 16-bit PCM made the
// engine's converter clamp them: a hard clip, heard as crackle and static that
// comes and goes with the game's loudness. Captured as float, the peaks are
// intact, and this brings them under the threshold smoothly instead:
//   target  t[n] = threshold / peak  when the frame's peak exceeds it, else 1
//   s[n]    minimum of t over the last N frames (monotonic deque)
//   r[n]    follows s down at once and back up with a release time constant
//   g[n]    average of r over the last N frames
//   out     input delayed by N-1 frames, times g
// Every r averaged into g for a frame comes from a window that contains that
// frame, so g never exceeds the frame's own target: no sample leaves above the
// threshold, and the gain ramps over the look-ahead instead of stepping.
class PeakLimiter {
public:
    static constexpr int kLookahead = 96; // 2 ms at 48 kHz

    explicit PeakLimiter(float threshold = 0.891f, double releaseSeconds = 0.08, double sampleRate = 48000.0)
        : threshold_(threshold), release_(1.0 - std::exp(-1.0 / (releaseSeconds * sampleRate))) {
        for (int i = 0; i < kLookahead; ++i) {
            delayL_[i] = 0.f; delayR_[i] = 0.f; gains_[i] = 1.0; dequeIndex_[i] = 0; dequeValue_[i] = 1.0;
        }
        gainSum_ = kLookahead;
    }

    // One frame in, the frame from N-1 frames ago out. Returns true when the
    // frame was over full scale; `limited` says whether the gain was below 1.
    bool process(float inL, float inR, float* outL, float* outR, bool* limited) {
        const float peak = std::fmax(std::fabs(inL), std::fabs(inR));
        const double target = peak > threshold_ ? threshold_ / peak : 1.0;
        const long long n = position_++;
        // Sliding minimum of the targets over the last kLookahead frames.
        while (dequeCount_ && dequeValue_[(dequeHead_ + dequeCount_ - 1) % kLookahead] >= target) --dequeCount_;
        const int tail = (dequeHead_ + dequeCount_) % kLookahead;
        dequeIndex_[tail] = n; dequeValue_[tail] = target; ++dequeCount_;
        while (dequeIndex_[dequeHead_] <= n - kLookahead) { dequeHead_ = (dequeHead_ + 1) % kLookahead; --dequeCount_; }
        const double windowMin = dequeValue_[dequeHead_];
        // Instant attack to the window minimum, smooth release back up.
        release_level_ = windowMin < release_level_ ? windowMin : release_level_ + (windowMin - release_level_) * release_;
        // Box average over the look-ahead; recomputed exactly once a second so
        // rounding in the running sum cannot accumulate.
        const int slot = static_cast<int>(n % kLookahead);
        gainSum_ += release_level_ - gains_[slot];
        gains_[slot] = release_level_;
        if (n % 48000 == 0) { gainSum_ = 0; for (int i = 0; i < kLookahead; ++i) gainSum_ += gains_[i]; }
        const double gain = gainSum_ / kLookahead;
        // Delay line: write this frame, read the one written kLookahead-1 frames ago.
        delayL_[slot] = inL; delayR_[slot] = inR;
        const int read = static_cast<int>((n + 1) % kLookahead);
        *outL = static_cast<float>(delayL_[read] * gain);
        *outR = static_cast<float>(delayR_[read] * gain);
        *limited = gain < 0.9999;
        return peak > 1.0f;
    }

private:
    float threshold_;
    double release_;
    double release_level_ = 1.0;
    long long position_ = 0;
    float delayL_[kLookahead];
    float delayR_[kLookahead];
    double gains_[kLookahead];
    double gainSum_ = 0;
    long long dequeIndex_[kLookahead];
    double dequeValue_[kLookahead];
    int dequeHead_ = 0;
    int dequeCount_ = 0;
};

static int16_t floatToPcm16(float value) {
    if (!(value == value)) return 0; // NaN from a misbehaving source
    if (value >= 1.0f) return 32767;
    if (value <= -1.0f) return -32768;
    return static_cast<int16_t>(std::lrint(value * 32767.0f));
}

static bool selfTestLimiter() {
    PeakLimiter limiter;
    const float threshold = 0.891f;
    const double pi = 3.14159265358979323846;
    float maxOut = 0.f, maxStep = 0.f, previous = 0.f;
    bool limited = false;
    // A 440 Hz sine at twice full scale must come out under the threshold, without steps.
    for (int i = 0; i < 48000; ++i) {
        const float in = static_cast<float>(2.0 * std::sin(2.0 * pi * 440.0 * i / 48000.0));
        float l = 0.f, r = 0.f;
        limiter.process(in, -in, &l, &r, &limited);
        maxOut = std::fmax(maxOut, std::fmax(std::fabs(l), std::fabs(r)));
        if (i > PeakLimiter::kLookahead) maxStep = std::fmax(maxStep, std::fabs(l - previous));
        previous = l;
    }
    if (maxOut > threshold + 1e-4f || maxStep > 0.2f) return false;
    // A quiet signal passes untouched once the gain has recovered (release ~80 ms).
    PeakLimiter quiet;
    for (int i = 0; i < 9600; ++i) {
        const float in = static_cast<float>(0.5 * std::sin(2.0 * pi * 440.0 * i / 48000.0));
        float l = 0.f, r = 0.f;
        quiet.process(in, in, &l, &r, &limited);
        const int source = i - (PeakLimiter::kLookahead - 1);
        const float expected = source < 0 ? 0.f : static_cast<float>(0.5 * std::sin(2.0 * pi * 440.0 * source / 48000.0));
        if (std::fabs(l - expected) > 1e-6f || limited) return false;
    }
    if (floatToPcm16(1.5f) != 32767 || floatToPcm16(-1.5f) != -32768 || floatToPcm16(0.5f) != 16384) return false;
    return true;
}

static bool selfTestRootWalk() {
    // Own process: its parent (shell, test runner) is not this executable.
    const DWORD self = GetCurrentProcessId();
    if (resolveCaptureRootPid(self) != self) return false;
    // Synthetic chains: 4 -> 3 -> 2 -> 1, same exe, creation times increasing with pid.
    ProcessTable table;
    table[1] = {0, L"Brave.exe"};
    table[2] = {1, L"brave.exe"};
    table[3] = {2, L"BRAVE.EXE"};
    table[4] = {3, L"brave.exe"};
    table[5] = {4, L"helper.exe"};
    table[6] = {7, L"a.exe"};
    table[7] = {6, L"a.exe"};
    auto inOrder = [](DWORD pid, ULONGLONG* created) { *created = pid * 100ull; return true; };
    if (resolveSameExecutableRoot(4, table, inOrder) != 1) return false;
    if (resolveSameExecutableRoot(5, table, inOrder) != 5) return false;
    // Parent created after the child: pid reuse, must not climb.
    auto reused = [](DWORD pid, ULONGLONG* created) { *created = pid == 2 ? 900 : pid * 100ull; return true; };
    if (resolveSameExecutableRoot(4, table, reused) != 3) return false;
    // Parent that cannot be opened stops the walk.
    auto unopenable = [](DWORD pid, ULONGLONG* created) { if (pid == 1) return false; *created = pid * 100ull; return true; };
    if (resolveSameExecutableRoot(4, table, unopenable) != 2) return false;
    // A parent cycle terminates (strictly increasing creation times cannot cycle; force equal ones).
    auto flat = [](DWORD, ULONGLONG* created) { *created = 1; return true; };
    if (resolveSameExecutableRoot(6, table, flat) != 6) return false;
    return true;
}

static HWND createProcessNameSelfTestWindow() {
    static const wchar_t className[] = L"BackspaceProcessAudioSelfTestWindow";
    WNDCLASSW windowClass{};
    windowClass.lpfnWndProc = DefWindowProcW;
    windowClass.hInstance = GetModuleHandleW(nullptr);
    windowClass.lpszClassName = className;
    if (!RegisterClassW(&windowClass) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return nullptr;
    return CreateWindowExW(0, className, L"", WS_OVERLAPPED, 0, 0, 100, 100,
        nullptr, nullptr, windowClass.hInstance, nullptr);
}

// One JSON line: the window's physical rectangle, its monitor's, and the flags
// the share needs. False when the window or its monitor is gone.
static bool printGeometry(HWND hwnd, bool includeProcess = false) {
    if (!IsWindow(hwnd)) return false;
    RECT frame{};
    // The extended frame bounds are the visible window without the invisible
    // resize border, which is what a viewer expects to see.
    if (FAILED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof(frame)))
        && !GetWindowRect(hwnd, &frame)) {
        return false;
    }
    // A minimized window has no on-screen rectangle: its DWM bounds are empty
    // or parked far off-screen. Report the rectangle it will be restored to, so
    // minimizing pauses the share (the renderer's card) instead of ending it —
    // only a closed window ends it.
    const bool minimized = IsIconic(hwnd) != FALSE;
    if (minimized) {
        WINDOWPLACEMENT placement{};
        placement.length = sizeof(placement);
        if (GetWindowPlacement(hwnd, &placement)) frame = placement.rcNormalPosition;
    }
    HMONITOR monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{};
    info.cbSize = sizeof(info);
    if (!GetMonitorInfoW(monitor, &info)) return false;
    // Whether the window is the one the user is working in. A window that is
    // not focused is where the share shows a paused card instead of the pixels
    // on top of it (the capture is of the display, see windowCropCapture.ts).
    const bool foreground = GetForegroundWindow() == GetAncestor(hwnd, GA_ROOT);
    // True while a D3D app runs in exclusive fullscreen: that app bypasses the
    // compositor, and a display capture of its output can stop delivering
    // frames through no fault of the share. The renderer uses this to explain
    // the gap instead of showing black, and resumes by itself when frames
    // return. SHQueryUserNotificationState is the documented signal for exactly
    // this state.
    const bool exclusive = d3dAppInExclusiveFullscreen();
    const std::string processName = includeProcess ? jsonEscape(windowProcessName(hwnd)) : std::string{};
    std::fprintf(stdout,
        includeProcess
            ? "{\"window\":[%ld,%ld,%ld,%ld],\"monitor\":[%ld,%ld,%ld,%ld],\"minimized\":%s,\"foreground\":%s,\"exclusive\":%s,\"process\":\"%s\"}\n"
            : "{\"window\":[%ld,%ld,%ld,%ld],\"monitor\":[%ld,%ld,%ld,%ld],\"minimized\":%s,\"foreground\":%s,\"exclusive\":%s}\n",
        static_cast<long>(frame.left), static_cast<long>(frame.top),
        static_cast<long>(frame.right - frame.left), static_cast<long>(frame.bottom - frame.top),
        static_cast<long>(info.rcMonitor.left), static_cast<long>(info.rcMonitor.top),
        static_cast<long>(info.rcMonitor.right - info.rcMonitor.left),
        static_cast<long>(info.rcMonitor.bottom - info.rcMonitor.top),
        minimized ? "true" : "false",
        foreground ? "true" : "false",
        exclusive ? "true" : "false",
        processName.c_str());
    std::fflush(stdout);
    return true;
}

// Activates a process-loopback IAudioClient for `pid` (its tree included or
// excluded). `stage` names the step that failed, for the ERROR line.
static HRESULT activateProcessLoopback(DWORD pid, bool include, ComPtr<IAudioClient>& client, const char** stage) {
    AUDIOCLIENT_ACTIVATION_PARAMS params{};
    params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId = pid;
    params.ProcessLoopbackParams.ProcessLoopbackMode = include ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT variant{};
    variant.vt = VT_BLOB;
    variant.blob.cbSize = sizeof(params);
    variant.blob.pBlobData = reinterpret_cast<BYTE*>(&params);
    ComPtr<Activation> completion;
    completion.Attach(new Activation());
    if (!completion->done) { *stage = "CreateEvent"; return HRESULT_FROM_WIN32(GetLastError()); }
    ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
    HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &variant, completion.Get(), &operation);
    if (FAILED(hr)) { *stage = "ActivateAudioInterfaceAsync"; return hr; }
    if (WaitForSingleObject(completion->done, 10000) != WAIT_OBJECT_0) { *stage = "activation-timeout"; return HRESULT_FROM_WIN32(ERROR_TIMEOUT); }
    if (FAILED(completion->result)) { *stage = "activation-result"; return completion->result; }
    client = completion->client;
    return S_OK;
}

int wmain(int argc, wchar_t** argv) {
    enablePerMonitorDpiAwareness();
    if (argc == 2 && wcscmp(argv[1], L"--self-test") == 0) {
        const std::wstring unicodeName = L"Jogo-\x6f22\x5b57.exe";
        const std::string expectedUnicodeName = std::string("Jogo-") + "\xE6\xBC\xA2\xE5\xAD\x97" + ".exe";
        if (wideToUtf8(unicodeName.data(), static_cast<int>(unicodeName.size())) != expectedUnicodeName) {
            std::fprintf(stderr, "SELF_TEST_FAIL UTF-8 process name\n");
            return 10;
        }
        if (jsonEscape("\"\\") != "\\\"\\\\") {
            std::fprintf(stderr, "SELF_TEST_FAIL JSON escaping\n");
            return 9;
        }
        HWND selfTestWindow = createProcessNameSelfTestWindow();
        if (!selfTestWindow) {
            std::fprintf(stderr, "SELF_TEST_FAIL process-name window\n");
            return 11;
        }
        wchar_t executablePath[32768]{};
        const DWORD executableLength = GetModuleFileNameW(nullptr, executablePath,
            static_cast<DWORD>(sizeof(executablePath) / sizeof(executablePath[0])));
        const wchar_t* executableBase = executablePath;
        for (DWORD i = 0; i < executableLength; ++i) {
            if (executablePath[i] == L'\\' || executablePath[i] == L'/') executableBase = executablePath + i + 1;
        }
        const std::string expectedProcessName = executableLength
            ? wideToUtf8(executableBase, static_cast<int>(executablePath + executableLength - executableBase))
            : std::string{};
        const std::string actualProcessName = windowProcessName(selfTestWindow);
        DestroyWindow(selfTestWindow);
        if (expectedProcessName.empty() || actualProcessName != expectedProcessName) {
            std::fprintf(stderr, "SELF_TEST_FAIL process-name lookup\n");
            return 12;
        }
        if (!selfTestLimiter()) {
            std::fprintf(stderr, "SELF_TEST_FAIL limiter\n");
            return 14;
        }
        if (!selfTestRootWalk()) {
            std::fprintf(stderr, "SELF_TEST_FAIL root-pid walk\n");
            return 13;
        }
        HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        if (FAILED(hr)) return fail("self-test.CoInitializeEx", hr, 4);
        ComPtr<Activation> completion;
        completion.Attach(new Activation());
        ComPtr<IAgileObject> agile;
        ComPtr<IMarshal> marshaler;
        hr = completion.As(&agile);
        if (FAILED(hr)) return fail("self-test.IAgileObject", hr, 8);
        hr = completion.As(&marshaler);
        if (FAILED(hr)) return fail("self-test.IMarshal", hr, 8);
        std::fprintf(stderr, "SELF_TEST_OK IAgileObject IMarshal JSON_ESCAPE UTF8_PROCESS_NAME WINDOW_PROCESS_LOOKUP ROOT_PID_WALK LIMITER\n");
        return 0;
    }
    // Window geometry for the borderless window-capture path: the renderer
    // captures the display the window is on and crops to this rectangle, which
    // is the one way to share a single window on Windows 10 without the yellow
    // capture border (Windows Graphics Capture draws it; display capture does
    // not). Physical pixels, JSON on stdout, one line.
    if (argc == 3 && (wcscmp(argv[1], L"geometry") == 0 || wcscmp(argv[1], L"geometry-watch") == 0)) {
        auto hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(_wcstoui64(argv[2], nullptr, 10)));
        if (!printGeometry(hwnd, wcscmp(argv[1], L"geometry") == 0)) {
            std::fprintf(stderr, "ERROR stage=geometry reason=invalid-window\n");
            return 3;
        }
        return 0;
    }
    // The same line, repeating while the window exists: one process for the
    // whole share instead of one spawn per poll, so the crop can follow a
    // window being dragged without the process cost of doing that at 10 Hz.
    if (argc == 4 && wcscmp(argv[1], L"geometry-watch") == 0) {
        auto hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(_wcstoui64(argv[2], nullptr, 10)));
        long interval = wcstol(argv[3], nullptr, 10);
        if (interval < 16) interval = 16;
        while (printGeometry(hwnd)) Sleep(static_cast<DWORD>(interval));
        std::fprintf(stderr, "GONE\n");
        std::fflush(stderr);
        return 0;
    }
    if (argc != 3) return 2;
    // Record the actual build on failure; GetVersionEx can report a compatibility version.
    using RtlGetVersionFn = LONG (WINAPI*)(OSVERSIONINFOW*);
    auto rtlGetVersion = reinterpret_cast<RtlGetVersionFn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion"));
    OSVERSIONINFOW version{};
    version.dwOSVersionInfoSize = sizeof(version);
    if (rtlGetVersion && rtlGetVersion(&version) == 0) {
        std::fprintf(stderr, "INFO windows=%lu.%lu build=%lu\n", version.dwMajorVersion, version.dwMinorVersion, version.dwBuildNumber);
        std::fflush(stderr);
    }
    const bool include = wcscmp(argv[1], L"window") == 0;
    DWORD pid = 0;
    if (include) {
        auto hwnd = reinterpret_cast<HWND>(static_cast<uintptr_t>(_wcstoui64(argv[2], nullptr, 10)));
        DWORD windowPid = 0;
        if (!IsWindow(hwnd) || !GetWindowThreadProcessId(hwnd, &windowPid) || !windowPid) return 3;
        pid = resolveCaptureRootPid(windowPid);
        std::fprintf(stderr, "INFO target-pid=%lu window-pid=%lu\n", static_cast<unsigned long>(pid), static_cast<unsigned long>(windowPid));
        std::fflush(stderr);
    } else if (wcscmp(argv[1], L"exclude") == 0) pid = wcstoul(argv[2], nullptr, 10);
    else return 2;
    if (!pid) return 3;
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) return fail("CoInitializeEx", hr, 4);
    // Event-driven: WASAPI signals when a packet is ready, so the pump sleeps in
    // the kernel instead of polling every few milliseconds. In shared mode the
    // engine period (about 10 ms) sets how often the event fires, so latency
    // stays low whatever the buffer size; the 100 ms buffer is headroom that lets
    // the pump ride out a scheduling hiccup without the engine dropping audio.
    // The wait timeout below covers a process that goes quiet.
    HANDLE packetReady = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (!packetReady) return fail("CreateEvent.packetReady", HRESULT_FROM_WIN32(GetLastError()), 5);
    // Float first: the engine mixes in float and a loud game goes past full
    // scale, which a 16-bit capture clamps (PeakLimiter). 16-bit PCM remains the
    // fallback for an engine that refuses float on this virtual device; either
    // way stdout carries 48 kHz s16le stereo, the format every client reads.
    // A refused Initialize leaves the client unusable, so the fallback activates
    // a new one after releasing the first: Windows 10 refuses a second client
    // for the same process while one is still open.
    ComPtr<IAudioClient> client;
    bool floatCapture = false;
    for (int attempt = 0; attempt < 2 && !client; ++attempt) {
        const bool wantFloat = attempt == 0;
        ComPtr<IAudioClient> candidate;
        const char* stage = "activation";
        hr = activateProcessLoopback(pid, include, candidate, &stage);
        if (FAILED(hr)) return fail(stage, hr, 5);
        WAVEFORMATEX format{};
        format.nChannels = 2; format.nSamplesPerSec = 48000;
        if (wantFloat) { format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT; format.wBitsPerSample = 32; }
        else { format.wFormatTag = WAVE_FORMAT_PCM; format.wBitsPerSample = 16; }
        format.nBlockAlign = static_cast<WORD>(format.nChannels * format.wBitsPerSample / 8);
        format.nAvgBytesPerSec = format.nSamplesPerSec * format.nBlockAlign;
        hr = candidate->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 1000000, 0, &format, nullptr);
        if (SUCCEEDED(hr)) { client = candidate; floatCapture = wantFloat; break; }
        if (!wantFloat) return fail("IAudioClient.Initialize", hr, 6);
        std::fprintf(stderr, "INFO float-capture-refused HRESULT=0x%08lx\n", static_cast<unsigned long>(hr));
        std::fflush(stderr);
    }
    std::fprintf(stderr, "INFO format=%s\n", floatCapture ? "float32-limited" : "pcm16");
    std::fflush(stderr);
    hr = client->SetEventHandle(packetReady);
    if (FAILED(hr)) return fail("IAudioClient.SetEventHandle", hr, 6);
    ComPtr<IAudioCaptureClient> capture;
    hr = client->GetService(IID_PPV_ARGS(&capture));
    if (FAILED(hr)) return fail("GetService", hr, 7);
    hr = client->Start();
    if (FAILED(hr)) return fail("IAudioClient.Start", hr, 7);
    _setmode(_fileno(stdout), _O_BINARY);
    // Real-time scheduling for the capture thread (MMCSS "Audio", the class
    // WASAPI clients use) so a busy game cannot starve the pump into glitches.
    DWORD mmcssTask = 0;
    HANDLE mmcss = AvSetMmThreadCharacteristicsW(L"Audio", &mmcssTask);
    std::fprintf(stderr, "INFO mmcss=%s event-driven=1\n", mmcss ? "on" : "off");
    std::fprintf(stderr, "READY\n");std::fflush(stderr);
    PeakLimiter limiter;
    std::vector<int16_t> converted;
    std::vector<BYTE> silence;
    bool running = true;
    CaptureStats stats;
    LARGE_INTEGER frequency{}, started{}, now{};
    QueryPerformanceFrequency(&frequency);
    QueryPerformanceCounter(&started);
    const auto elapsedSeconds = [&]() {
        QueryPerformanceCounter(&now);
        return static_cast<unsigned long long>((now.QuadPart - started.QuadPart) / frequency.QuadPart);
    };
    unsigned long long nextReport = 30;
    constexpr size_t outputBlockAlign = 4; // s16 stereo on stdout
    while (running) {
        // The timeout only bounds how long a dead stream goes unnoticed; packets
        // normally arrive every ~10 ms through the event.
        const DWORD waited = WaitForSingleObject(packetReady, 100);
        if (waited != WAIT_OBJECT_0 && waited != WAIT_TIMEOUT) break;
        UINT32 next = 0;
        bool drained = false;
        // Drain everything queued: one event can cover several packets.
        while (SUCCEEDED(capture->GetNextPacketSize(&next)) && next) {
            BYTE* bytes = nullptr; UINT32 frames = 0; DWORD flags = 0;
            if (FAILED(capture->GetBuffer(&bytes, &frames, &flags, nullptr, nullptr))) { running = false; break; }
            drained = true;
            stats.frames += frames;
            if (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) ++stats.discontinuities;
            if (flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) ++stats.timestampErrors;
            const bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
            const BYTE* out = bytes;
            const size_t count = static_cast<size_t>(frames) * outputBlockAlign;
            if (floatCapture) {
                // Silent packets still go through the limiter: its look-ahead
                // delay must stay continuous, or the tail of the previous packet
                // would be lost.
                converted.resize(static_cast<size_t>(frames) * 2);
                const float* samples = reinterpret_cast<const float*>(bytes);
                for (UINT32 i = 0; i < frames; ++i) {
                    float l = 0.f, r = 0.f;
                    bool limited = false;
                    const float inL = silent ? 0.f : samples[i * 2];
                    const float inR = silent ? 0.f : samples[i * 2 + 1];
                    if (limiter.process(inL, inR, &l, &r, &limited)) ++stats.overFrames;
                    if (limited) ++stats.limitedFrames;
                    converted[i * 2] = floatToPcm16(l);
                    converted[i * 2 + 1] = floatToPcm16(r);
                }
                out = reinterpret_cast<const BYTE*>(converted.data());
            } else if (silent) {
                silence.assign(count, 0);
                out = silence.data();
            }
            const bool written = std::fwrite(out, 1, count, stdout) == count;
            capture->ReleaseBuffer(frames);
            if (!written) { running = false; break; }
        }
        if (waited == WAIT_TIMEOUT && !drained) ++stats.idleWaits;
        // One flush per wake-up instead of one per packet.
        if (running && std::fflush(stdout) != 0) running = false;
        const unsigned long long seconds = elapsedSeconds();
        if (seconds >= nextReport) {
            printStats(stats, seconds);
            nextReport = (seconds / 30 + 1) * 30;
        }
    }
    printStats(stats, elapsedSeconds());
    if (mmcss) AvRevertMmThreadCharacteristics(mmcss);
    CloseHandle(packetReady);
    client->Stop();
    return 0;
}
