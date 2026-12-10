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
};

static void printStats(const CaptureStats& stats, unsigned long long seconds) {
    std::fprintf(stderr, "STATS frames=%llu discontinuities=%llu timestamp_errors=%llu idle_waits=%llu seconds=%llu\n",
        stats.frames, stats.discontinuities, stats.timestampErrors, stats.idleWaits, seconds);
    std::fflush(stderr);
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
        std::fprintf(stderr, "SELF_TEST_OK IAgileObject IMarshal JSON_ESCAPE UTF8_PROCESS_NAME WINDOW_PROCESS_LOOKUP ROOT_PID_WALK\n");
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
    if (!completion->done) return fail("CreateEvent", HRESULT_FROM_WIN32(GetLastError()), 5);
    ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
    hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &variant, completion.Get(), &operation);
    if (FAILED(hr)) return fail("ActivateAudioInterfaceAsync", hr, 5);
    if (WaitForSingleObject(completion->done, 10000) != WAIT_OBJECT_0) return fail("activation-timeout", HRESULT_FROM_WIN32(ERROR_TIMEOUT), 5);
    if (FAILED(completion->result)) return fail("activation-result", completion->result, 5);
    auto client = completion->client;
    WAVEFORMATEX format{};
    format.wFormatTag = WAVE_FORMAT_PCM; format.nChannels = 2; format.nSamplesPerSec = 48000;
    format.wBitsPerSample = 16; format.nBlockAlign = 4; format.nAvgBytesPerSec = 192000;
    // Event-driven: WASAPI signals when a packet is ready, so the pump sleeps in
    // the kernel instead of polling every few milliseconds. In shared mode the
    // engine period (about 10 ms) sets how often the event fires, so latency
    // stays low whatever the buffer size; the 100 ms buffer is headroom that lets
    // the pump ride out a scheduling hiccup without the engine dropping audio.
    // The wait timeout below covers a process that goes quiet.
    HANDLE packetReady = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (!packetReady) return fail("CreateEvent.packetReady", HRESULT_FROM_WIN32(GetLastError()), 5);
    hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 1000000, 0, &format, nullptr);
    if (FAILED(hr)) return fail("IAudioClient.Initialize", hr, 6);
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
            const size_t count = static_cast<size_t>(frames) * format.nBlockAlign;
            if (flags & AUDCLNT_BUFFERFLAGS_SILENT) { silence.assign(count, 0); bytes = silence.data(); }
            const bool written = std::fwrite(bytes, 1, count, stdout) == count;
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
