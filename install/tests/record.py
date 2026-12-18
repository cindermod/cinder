"""Record an installer run as an asciicast (v2) and print the final screen.

  python install/tests/record.py OUT.cast [--at SECONDS] -- sh install/install.sh --dry-run --yes

The command runs with its output in a pipe; install.sh draws as on a terminal when
CINDER_TEST_TTY=1 (dry runs only), which this sets. With pyte installed, the escape sequences are
played on an emulated 100x40 terminal and the final screen is printed, so the in-place redraws
(spinners, the progress bar, step lines turning into ticks) can be checked as a person sees them.
--at also prints the screen as it was that many seconds in (mid-step, e.g. the scan's live list).
"""
import json, os, subprocess, sys, time

COLS, ROWS = 100, 40


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    out = sys.argv[1]
    opts = sys.argv[2:sys.argv.index("--")]
    at = float(opts[opts.index("--at") + 1]) if "--at" in opts else None
    cmd = sys.argv[sys.argv.index("--") + 1:]
    env = dict(os.environ, CINDER_TEST_TTY="1", TERM="xterm-256color", COLUMNS=str(COLS), LANG="C.UTF-8")
    start = time.time()
    events = []
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env)
    fd = p.stdout.fileno()
    while True:
        chunk = os.read(fd, 4096)
        if not chunk:
            break
        events.append((round(time.time() - start, 3), chunk.decode("utf-8", "replace")))
    rc = p.wait()
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps({"version": 2, "width": COLS, "height": ROWS, "timestamp": int(start),
                            "title": " ".join(cmd)}) + "\n")
        for t, data in events:
            f.write(json.dumps([t, "o", data]) + "\n")
    try:
        import pyte
    except ImportError:
        print(f"recorded {len(events)} chunks to {out} (pip install pyte to see the final screen)")
        return rc
    def show(until):
        screen = pyte.Screen(COLS, 400)
        stream = pyte.Stream(screen)
        for t, data in events:
            if t > until:
                break
            stream.feed(data.replace("\n", "\r\n"))
        lines = [l.rstrip() for l in screen.display]
        while lines and not lines[-1]:
            lines.pop()
        print("\n".join(lines))
    if at is not None:
        show(at)
        print(f"\n[the screen {at:.1f}s in]\n")
    show(float("inf"))
    print(f"\n[{len(events)} chunks over {events[-1][0] if events else 0:.1f}s, exit {rc}, cast: {out}]")
    return rc


if __name__ == "__main__":
    sys.exit(main())
