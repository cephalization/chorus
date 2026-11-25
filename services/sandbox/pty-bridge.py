#!/usr/bin/env python3
"""A shell on a pseudo-terminal, for a person at a terminal in the console.

Started by the sandbox daemon, one per terminal:

    pty-bridge.py <cwd> <cols> <rows>

stdin is what the person types, stdout is what the terminal shows, and file descriptor 3
carries size changes, one "cols rows" line each. It exits with the shell's exit code.
"""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

cwd, cols, rows = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
CONTROL = 3

pid, fd = pty.fork()
if pid == 0:
    try:
        os.chdir(cwd)
    except OSError:
        os.chdir("/work")
    env = dict(os.environ)
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    # These are set for the agents' unattended commands. A person can answer a prompt.
    for name in ("CI", "GIT_TERMINAL_PROMPT", "DEBIAN_FRONTEND"):
        env.pop(name, None)
    os.execvpe("bash", ["bash", "-i"], env)


def resize(c, r):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(1, r), max(1, c), 0, 0))


resize(cols, rows)
pending = b""
watched = [0, fd, CONTROL]
code = 0
try:
    while True:
        ready, _, _ = select.select(watched, [], [])
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if not data:
                # The daemon went away: end the shell with it.
                os.kill(pid, signal.SIGHUP)
                break
            os.write(fd, data)
        if CONTROL in ready:
            data = os.read(CONTROL, 4096)
            if not data:
                watched.remove(CONTROL)
                continue
            pending += data
            *lines, pending = pending.split(b"\n")
            for line in lines:
                try:
                    c, r = (int(part) for part in line.split())
                    resize(c, r)
                except (ValueError, OSError):
                    pass
finally:
    try:
        _, status = os.waitpid(pid, 0)
        code = os.waitstatus_to_exitcode(status)
    except ChildProcessError:
        pass
sys.exit(code if code >= 0 else 128 - code)
