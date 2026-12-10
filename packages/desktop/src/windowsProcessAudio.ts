import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';

/** A helper owns exactly one WASAPI process-tree capture. PCM is 48kHz stereo s16le. */
export class WindowsProcessAudio {
  private child: ChildProcessWithoutNullStreams | null = null;
  constructor(private readonly executable: string, private readonly onData: (data: Buffer) => void, private readonly onEnded: () => void, private readonly onDiagnostic: (message: string) => void = console.warn) {}
  stop(): void { const child = this.child; this.child = null; child?.kill(); }
  async start(sourceId: string, appPid: number): Promise<boolean> {
    this.stop();
    const match = /^window:(\d+):\d+$/.exec(sourceId);
    if (!match && !/^screen:/.test(sourceId)) return false;
    const child = spawn(this.executable, match ? ['window', match[1]!] : ['exclude', String(appPid)], { windowsHide: true });
    this.child = child;
    return new Promise((resolve) => {
      let ready = false;
      let settled = false;
      let status = '';
      const timer = setTimeout(() => { status += '\nreadiness-timeout'; finish(false); }, 12000);
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (!ok) this.onDiagnostic(status.trim() || 'capture failed before readiness');
        if (!ok && this.child === child) this.stop();
        resolve(ok);
      };
      let line = '';
      child.stderr.on('data', (data: Buffer) => {
        const text = data.toString();
        status = (status + text).slice(-1024);
        if (!ready && /(?:^|\n)READY\r?\n/.test(status) && this.child === child) { ready = true; finish(true); }
        // The helper reports the target it resolved and its scheduling
        // (`INFO ...`) and, while capturing, its counters (`STATS ...`: frames,
        // discontinuities, idle waits).
        // They go to the diagnostic log: that is the only way to tell a capture
        // that drops data from a playback-side glitch on a user's machine.
        line += text;
        const lines = line.split(/\r?\n/);
        line = lines.pop() ?? '';
        if (line.length > 1024) line = line.slice(-1024);
        for (const entry of lines) {
          if (/^(?:STATS|INFO) /.test(entry)) this.onDiagnostic(entry);
        }
      });
      let remainder = Buffer.alloc(0);
      child.stdout.on('data', (data: Buffer) => {
        if (!ready || this.child !== child) return;
        const bytes = Buffer.concat([remainder, data]);
        const length = bytes.length - bytes.length % 4;
        if (length) this.onData(bytes.subarray(0, length));
        remainder = Buffer.from(bytes.subarray(length));
      });
      child.on('error', (error: Error) => { status += `\nspawn: ${error.message}`; finish(false); });
      child.on('exit', (code, signal) => {
        status += `\nexit=${code} signal=${signal ?? 'none'}`;
        finish(false);
        if (this.child === child) { this.child = null; if (ready) this.onEnded(); }
      });
    });
  }
}
