# Pigeonhole 1.4.1-beta.9

First paint first: the window now comes up before the network bring-up,
and a boot-performance probe ships with the repo.

## The window paints while the network stack comes up

App boot used to run the whole network bring-up BEFORE creating the
window: per-workspace proxy application awaited serially, then the
interface watcher, the socket-pool warm-up and the traffic meters. With
real proxy workspaces on a real network that is a serial hazard - first
paint = proxy I/O + renderer load, growing with every workspace routed
through the pool.

The chrome shell never routes through a workspace exit, and guests only
navigate once the user interacts (well after the proxy pass completes),
so none of that work needs to block the first paint. createWindow() now
runs right after the cheap local wiring (store, extensions, CJK kit,
protocol, IPC, downloads, menu, workspace sessions, app lock), and the
traffic meters, the proxy pass, the interface watcher, wake recovery and
the socket pool come up behind the paint.

## Measured, not guessed

A new boot timeline joins the toolbox: boot the app with PH_BOOT_TRACE=1
(silent in production) and the main process prints a per-phase trace to
stderr; scripts/boot-perf.mjs does that for you over several runs and
reports the per-phase costs plus a median time-to-paint. The trace
writes synchronously to fd 2, so even a hard kill of the probe cannot
lose it.

Fresh-config numbers: main-process boot completes at ~60ms and the
median time-to-paint is ~320ms before and after the reorder (within run
noise). The change removes the paint-vs-network dependency - the
typical-case cost was already small, the tail case (proxy workspaces,
slow networks) is what stops being able to hurt.

## Tests

U10 tripwires in the uifix suite pin the ordering permanently:
createWindow() must precede the proxy bring-up in whenReady, the trace
must be env-gated, fd-2 synchronous, and the ready-to-show mark must
exist. uifix: 35 -> 40 checks; the full gate - sixteen suites, 424
checks - is green before and after.
