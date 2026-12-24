/*
 * Cooperative pthread_* shim for the st core, built on Emscripten fibers.
 *
 * The st core has no SharedArrayBuffer, so no real concurrency. FFmpeg n9's
 * fftools scheduler (fftools/ffmpeg_sched.c) still calls real
 * pthread_create/mutex/cond, so every "thread" here is a cooperatively
 * scheduled fiber. Exactly one fiber's C code runs at a time, and control
 * passes only at a blocking point (mutex contention, cond wait, join, sleep).
 *
 * Symbols are reached by linker wrapping (`-Wl,--wrap=pthread_create` etc.,
 * see build/ffmpeg-wasm.sh), not by FFmpeg including pthread_fiber.h.
 * Emscripten's non-pthread libc stub (system/lib/pthread/library_pthread_stub.c)
 * defines several of these names as strong symbols; wrapping redirects only
 * the symbols replaced and leaves the rest of that stub (pthread_rwlock_*,
 * sem_*, barriers) alone.
 *
 * With PFIBER_JSPI (the opt-in core-jspi build) the scheduler is the same but
 * a switch suspends the wasm stack through JSPI instead of swapping Asyncify
 * fibers, so there are no asyncify stacks. See src/bind/ffmpeg/bind.js.
 */

#ifdef PFIBER_JSPI
#include <emscripten/em_js.h>
#else
#include <emscripten/fiber.h>
#endif
#include <emscripten/emscripten.h>
#include <emscripten/stack.h>

#include "libavutil/log.h"

#include <pthread.h>
#include <errno.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* Threads one FFmpeg run can have alive at once: one per demuxer, decoder,
 * filtergraph, encoder and muxer, well under a dozen for a typical transcode.
 * Overridable at build time.
 *
 * The cost is per live fiber, not per slot: a fiber allocates its C stack and
 * asyncify stack on creation and frees them when reaped. __wrap_pthread_create
 * reports the ceiling and returns EAGAIN rather than growing past the table. */
#ifndef PFIBER_MAX
#define PFIBER_MAX 48
#endif

/* Each fiber gets a C stack and a separate asyncify stack that
 * emscripten_fiber_swap unwinds into.
 *
 * The two must be the same size. Unwinding saves every frame onto the asyncify
 * stack, so it has to hold the deepest chain the fiber can be in, which the C
 * stack bounds. Too small does not fault: the unwind writes past the end of
 * the region and the damage shows up later as something unrelated, like a st
 * core that hangs on some transcodes and not others.
 *
 * 8MB because 2MB overflowed in the filter task, which carries the deepest
 * chain in the program: filter_thread -> read_frames -> ... -> avcodec_open2
 * -> ... -> av_log.
 *
 * Unrelated to -sASYNCIFY_STACK_SIZE, which sizes the single module-wide stack
 * that only emscripten_sleep() uses. Nothing here calls that. */
#define PFIBER_STACK_SIZE (8 * 1024 * 1024)
#ifdef PFIBER_JSPI
/* Suspended JSPI stacks live in the engine, not in this region. */
#define PFIBER_ASYNCIFY_STACK_SIZE 0
#else
#define PFIBER_ASYNCIFY_STACK_SIZE (8 * 1024 * 1024)
#endif

/* Both stacks come out of one allocation, asyncify stack last, with this much
 * slack after it.
 *
 * The asyncify stack can be overrun because nothing checks it while it is
 * written (see pf_check_asyncify_stack), and it is written upward from the
 * bottom of its region, so an overrun runs off the top. In a separate malloc
 * that top end is whatever the heap put next, for a fiber created mid-transcode
 * FFmpeg's own buffers. The overrun is then silent and the run dies later
 * somewhere unrelated.
 *
 * With the slack last in the fiber's own allocation, an overrun crosses dead
 * space first. Once it does, the stack pointer is past the end of the asyncify
 * region that pf_check_asyncify_stack compares against, so the run reports an
 * overrun and stops. 1MB is more unwinding than any FFmpeg call does; reaching
 * the far end means unbounded recursion. */
#ifdef PFIBER_JSPI
#define PFIBER_GUARD_SIZE 0
#else
#define PFIBER_GUARD_SIZE (1 * 1024 * 1024)
#endif
/* The wasm C ABI requires a 16-byte aligned stack and the compiler relies on
 * it: musl's __stdio_write forms iov+1 as `iov | 8`, which is iov when the
 * stack is only 8-byte aligned, so it passes a zero-length iovec and loops
 * forever. malloc only guarantees 8, so the region is over-allocated and
 * aligned by hand. */
#define PFIBER_STACK_ALIGN 16
/* C stack first, then the asyncify stack, then the slack. */
#define PFIBER_REGION_SIZE \
    (PFIBER_STACK_SIZE + PFIBER_ASYNCIFY_STACK_SIZE + PFIBER_GUARD_SIZE)

/* g_main runs main() on the module's own stack (-sSTACK_SIZE=5MB in
 * build/ffmpeg-wasm.sh), not one allocated here, so its asyncify stack has to
 * cover that. 64KB and 1MB were not enough: ffmpeg_opt_run -> transcode ->
 * scheduler_run -> sch_wait -> pthread_cond_timedwait -> the scheduler is a
 * deep chain to unwind. */
#define PFIBER_MAIN_ASYNCIFY_STACK_SIZE (8 * 1024 * 1024)

typedef struct pfiber {
#ifdef PFIBER_JSPI
    int started;                /* its stack has been entered at least once */
#else
    emscripten_fiber_t ctx;
#endif
    char *region;               /* the malloc block holding both stacks */
    char *c_stack;
    char *asyncify_stack;
    size_t c_stack_size;
    size_t asyncify_stack_size;
    enum { PF_FREE, PF_RUNNABLE, PF_BLOCKED, PF_DONE } state;
    void *(*start_routine)(void *);
    void *arg;
    void *retval;
    int detached;
    struct pfiber *join_waiter;  /* fiber blocked in pthread_join on this one */
    void *wait_on;               /* mutex/cond pointer this fiber is blocked on */
    int has_deadline;            /* set while blocked in pthread_cond_timedwait */
    double deadline_ms;          /* pf_now_ms() value this fiber's wait expires at */
    int woke_by_timeout;         /* set by the scheduler when it expires a deadline */
    double blocked_since_ms;      /* when it last went PF_BLOCKED, 0 when runnable */
} pfiber_t;

static pfiber_t g_table[PFIBER_MAX];
static pfiber_t g_main;
static pfiber_t *g_current = NULL;
static int g_initialized = 0;

/* Backing struct for a pthread_mutex_t. The opaque musl struct is treated as
 * a lazily allocated pointer to one of these, stored in its first
 * sizeof(void*) bytes (so a zero-initialized PTHREAD_MUTEX_INITIALIZER mutex
 * means "not yet allocated").
 *
 * epoch is bumped by every pfiber_reset(). Most of FFmpeg's mutexes are
 * file-scope statics, so the block outlives the exec() that filled it, and
 * with it the owner left by a fiber that was mid-lock when that exec ended. A
 * later exec() would block forever on a lock held by a fiber that no longer
 * exists. */
typedef struct {
    pfiber_t *owner;
    unsigned epoch;
} pf_mutex_t;

static unsigned g_epoch = 1;

/* Values this file writes into a pthread_once_t. See __wrap_pthread_once. */
#define PF_ONCE_RUNNING 2
#define PF_ONCE_DONE 1

/* Wall-clock of the last fiber switch, and the switch and wait counts since
 * the call started. A stall is progress that stopped, not one long wait:
 * ffmpeg_sched's sch_wait() polls on a short timeout, so a pipeline that never
 * finishes shows up as thousands of short waits.
 *
 * The clock is the last switch, not the last time something became runnable.
 * They differ when the scheduler thrashes: fibers that keep waking each other
 * and going back to sleep would never let a runnable-based clock expire. The
 * counts in the report say which case it is. */
static double g_last_switch_ms;
static unsigned long long g_switches;
static unsigned long long g_idle_waits;
/* Switches in the window the rate below is measured over, and where that
 * window started. */
static unsigned long long g_reported_switches;
static double g_rate_ms;
/* Passes of the contended-mutex wait loop, counted per fiber so the report
 * below can name which one is stuck and on what. See __wrap_pthread_mutex_lock
 * for why the stall reports cannot see this case on their own. */
static unsigned long long g_mutex_spins;
/* g_main's stack bounds. Read during reset, because once a fiber has run they
 * report whichever fiber was last entered. */
#ifndef PFIBER_JSPI
static void *g_main_stack_base, *g_main_stack_limit;
#endif

/* Same epoch mechanism as pf_mutex_t, for the same reason: FFmpeg's cond_vars
 * are file-scope statics that are never destroyed, so the block outlives the
 * exec() that allocated it. Waiters live in pfiber_t.wait_on, which
 * pfiber_reset() clears, so none carries across a call; the epoch reclaims the
 * block rather than invalidating anything. */
typedef struct {
    unsigned epoch;
} pf_cond_t;

static double pf_now_ms(void);
static int pfiber_index_of(pfiber_t *f);

/* The clock as the scheduler last read it. A read is a call into JavaScript
 * and audio switches fibers tens of thousands of times a second, so one read
 * serves a whole pass. */
static double g_now_ms;

static pfiber_t *pfiber_at(int idx)
{
    return idx < 0 ? &g_main : &g_table[idx];
}

/* Block and wake in one place each so blocked_since_ms cannot go stale: a
 * stall report must be able to rule out a runnable fiber that looks blocked. */
static void pf_block(pfiber_t *f)
{
    f->state = PF_BLOCKED;
    f->blocked_since_ms = g_now_ms;
}

static void pf_unblock(pfiber_t *f)
{
    f->state = PF_RUNNABLE;
    f->blocked_since_ms = 0;
}

/* Spin until a pthread_cond_timedwait deadline comes due, or until
 * `wake_at_ms` (0 meaning "no deadline of my own"), then return so the
 * caller's scheduler loop can re-pick who runs.
 *
 * This cannot yield to the browser. Emscripten implements
 * emscripten_fiber_swap in src/lib/libasync.js: the swap unwinds the outgoing
 * fiber to JS and the trampoline rewinds into the incoming one, which leaves
 * Asyncify.state at Rewinding for as long as any fiber's C code runs.
 * emscripten_sleep() reaches Asyncify.handleSleep(), which only starts a sleep
 * when the state is Normal. In Rewinding it takes the "stop a resume" branch:
 * calls _asyncify_stop_rewind(), frees currData, and returns without sleeping.
 * That leaves the rewound fiber stack live with its asyncify data gone.
 * Spinning is the only correct option short of not using fibers.
 *
 * The spin is bounded. It only waits for a deadline, and FFmpeg's are short
 * (ffmpeg_sched's sch_wait() polls every 5ms). A run that goes
 * PF_STALL_REPORT_MS without a fiber switch is reported fiber by fiber with
 * its switch and wait counts, so a stall is diagnosable from a log instead of
 * a frozen tab. One with no deadline pending is a real deadlock and aborts.
 */
#define PF_STALL_REPORT_MS 5000
/* Switches in one second that mean a livelock. Every blocking point is a
 * switch and a long transcode does tens of thousands spread over seconds;
 * thousands inside one second is the scheduler passing control around without
 * the pipeline moving. */
#define PF_SWITCH_REPORT_PER_SEC 2000
/* Passes between clock reads, to amortize the clock cost. See pf_idle_wait. */
#define PF_IDLE_CLOCK_EVERY 4096

/* Reports go to console.error and to Module.logger.
 *
 * console.error alone cannot diagnose a hang. The runners capture
 * Module.logger, not the console: scripts/fate/run.mjs keeps the last 200
 * logger lines in the results JSON. Node writes console.error to a pipe
 * asynchronously, so a report can be lost when the process is SIGKILLed at a
 * watchdog, which is when a hang produces its reports. Module.logger is
 * collected in-process. */
EM_JS(void, pf_report_js, (const char *s), {
  var msg = UTF8ToString(s);
  console.error(msg);
  var logger = Module['logger'];
  if (logger) logger({ type: 'stderr', message: msg });
});

/* Writes every fiber's state, what it is blocked on and for how long. */
static void pf_report_stall(double now_ms)
{
    static const char *names[] = { "free", "runnable", "blocked", "done" };
    char buf[2048];
    int n = snprintf(buf, sizeof(buf),
                     "pthread-fiber: stalled, after %llu switches and %llu "
                     "waits. fibers:",
                     g_switches, g_idle_waits);
    for (int i = -1; i < PFIBER_MAX; i++) {
        pfiber_t *f = pfiber_at(i);
        if (f->state == PF_FREE)
            continue;
        n += snprintf(buf + n, sizeof(buf) - n, " [%d %s on %p%s",
                      pfiber_index_of(f), names[f->state], f->wait_on,
                      f->has_deadline ? " timed" : "");
        if (f->state == PF_BLOCKED)
            n += snprintf(buf + n, sizeof(buf) - n, " for %.0fms",
                          now_ms - f->blocked_since_ms);
        n += snprintf(buf + n, sizeof(buf) - n, "]");
        if (n >= (int)sizeof(buf) - 96)
            break;
    }
    snprintf(buf + n, sizeof(buf) - n, "\n");
    pf_report_js(buf);
}

/* Reports the two shapes of stall. Called wherever the scheduler regains
 * control, so it runs even when the run never becomes idle: a fiber that spins
 * without blocking would otherwise keep the diagnostic quiet. */
static void pf_report_if_stalled(double now)
{
    /* Fast audio and slow frames look the same as a stall from here, so only
     * someone looking for a hang gets these. */
    if (av_log_get_level() < AV_LOG_DEBUG)
        return;

    /* No switch for too long: nothing is runnable. pf_idle_wait's abort
     * catches that unless a poll is still pending, and ffmpeg_sched's main
     * fiber keeps one, polling stats_period apart for the muxers. */
    if (now - g_last_switch_ms > PF_STALL_REPORT_MS) {
        g_last_switch_ms = now;
        pf_report_stall(now);
        return;
    }

    /* Livelock: fibers keep waking each other and going back to sleep. Every
     * wait is short, so the check above cannot see it. The switch rate tells it
     * apart from a pipeline doing real work. */
    if (now - g_rate_ms >= 1000) {
        unsigned long long switches = g_switches - g_reported_switches;
        double window_ms = now - g_rate_ms;
        g_rate_ms = now;
        g_reported_switches = g_switches;
        if (switches > PF_SWITCH_REPORT_PER_SEC) {
            char msg[160];
            snprintf(msg, sizeof(msg),
                     "pthread-fiber: %llu switches in %.0fms, and %llu waits.\n",
                     switches, window_ms, g_idle_waits);
            pf_report_js(msg);
            pf_report_stall(now);
            return;
        }
    }
}

static void pf_idle_wait(double wake_at_ms)
{
    double now = pf_now_ms();
    g_idle_waits++;

    /* Sample the clock in batches. pf_now_ms is a clock_gettime, a JavaScript
     * import under Emscripten, so reading it every iteration turns a 5ms wait
     * into millions of JS calls and makes a whole transcode look like a hang.
     *
     * Only the sample can change anything: this fiber is the only one running,
     * so nothing can wake, block or arm a deadline until control leaves here.
     * Clock-dependent checks belong in the sampled pass. */
    for (unsigned long long i = 0;; i++) {
        if (i % PF_IDLE_CLOCK_EVERY != 0)
            continue;

        int woke_someone = 0;
        now = pf_now_ms();
        for (int k = -1; k < PFIBER_MAX; k++) {
            pfiber_t *f = pfiber_at(k);
            if (f->state == PF_BLOCKED && f->has_deadline) {
                if (now >= f->deadline_ms) {
                    f->wait_on = NULL;
                    f->has_deadline = 0;
                    f->woke_by_timeout = 1;
                    pf_unblock(f);
                    woke_someone = 1;
                }
            }
        }
        /* Before handing control back: ffmpeg_sched's main fiber keeps a poll
         * pending and wakes this loop every stats_period, so an earlier return
         * would skip the checks on every pass. */
        pf_report_if_stalled(now);

        /* Return as soon as a fiber is runnable. Falling through to the checks
         * below would abort on the deadline just expired, since the fiber it
         * woke is no longer a pending deadline. */
        if (woke_someone)
            return;

        int something_can_wake_us = wake_at_ms > 0;
        for (int k = -1; k < PFIBER_MAX; k++) {
            pfiber_t *f = pfiber_at(k);
            if (f->state == PF_BLOCKED && f->has_deadline)
                something_can_wake_us = 1;
        }
        if (!something_can_wake_us) {
            /* Reached when no fiber is runnable, or a sleeper waits on its
             * own deadline. With no deadline left nothing can run again. */
            char msg[256];
            snprintf(msg, sizeof(msg),
                     "pthread-fiber: no fiber is runnable and none has a "
                     "pending deadline, so nothing can ever run again.\n");
            pf_report_js(msg);
            abort();
        }

        if (wake_at_ms > 0 && now >= wake_at_ms)
            return;
    }
}

static int pfiber_index_of(pfiber_t *f)
{
    return (f == &g_main) ? -1 : (int)(f - g_table);
}

/* Wall-clock milliseconds, matching av_gettime()'s gettimeofday() basis:
 * fftools builds pthread_cond_timedwait's abstime from av_gettime(), so this
 * needs to be comparable to that, not CLOCK_MONOTONIC. */
static double pf_now_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

/*
 * (Re)capture the main fiber's context. Called at the start of every top-level
 * invocation, not just the first.
 *
 * bind.js wraps each exec()/ffprobe() in stackSave()/stackRestore(), because
 * ffmpeg finishes by calling exit(), which Emscripten implements by throwing,
 * and nothing unwinds the wasm stack for it. Each call therefore runs on a
 * stack pointer the previous call moved and put back, while
 * emscripten_fiber_init_from_current_context() captures the stack pointer as
 * it is now. Captured once, every later call inherits a context for a stack
 * frame that no longer exists: the first exec() transcodes fine and the second
 * spins at 100% CPU during startup, where neither the browser nor Node can
 * pause it because it never reaches a safepoint.
 *
 * Freeing the table entries here is safe even if the previous call died with
 * fibers still runnable: clearing g_table leaves no pointer to them, so the
 * scheduler never selects one again. A fiber must not free its own stack, which
 * is why this runs here and not in the trampoline.
 */
static void pfiber_reset(void)
{
    for (int i = 0; i < PFIBER_MAX; i++) {
        free(g_table[i].region);
    }
    memset(g_table, 0, sizeof(g_table));
    /* Epoch 0 is never handed out, so a wrapped counter cannot make a stale
     * mutex look current. */
    if (++g_epoch == 0)
        g_epoch = 1;

    /* Free before the memset below drops the pointer. Otherwise every exec()
     * leaks the stack and an app that runs ffmpeg thousands of times runs the
     * heap out. */
    free(g_main.asyncify_stack);
    memset(&g_main, 0, sizeof(g_main));
    g_main.state = PF_RUNNABLE;
#ifdef PFIBER_JSPI
    g_main.started = 1;
#else
    /* See g_main_stack_base: this is the one moment they still describe it. */
    g_main_stack_base = (void *)emscripten_stack_get_base();
    g_main_stack_limit = (void *)emscripten_stack_get_end();
    /* Slack for the same reason as a fiber's region, see PFIBER_GUARD_SIZE.
     * g_main carries the deepest chain in the program. asyncify_stack_size
     * stays the usable size that pf_check_asyncify_stack compares against. */
    g_main.asyncify_stack = malloc(PFIBER_MAIN_ASYNCIFY_STACK_SIZE + PFIBER_GUARD_SIZE);
    g_main.asyncify_stack_size = PFIBER_MAIN_ASYNCIFY_STACK_SIZE;
    if (!g_main.asyncify_stack) {
        pf_report_js("pthread-fiber: out of memory for the main fiber's "
                     "asyncify stack\n");
        abort();
    }
    emscripten_fiber_init_from_current_context(&g_main.ctx, g_main.asyncify_stack,
                                                g_main.asyncify_stack_size);
#endif
    g_current = &g_main;
    g_now_ms = g_last_switch_ms = pf_now_ms();
    g_switches = 0;
    g_idle_waits = 0;
    g_reported_switches = 0;
    g_rate_ms = g_last_switch_ms;
    g_mutex_spins = 0;
    g_initialized = 1;
}

/* Exported so bind.js can call it at the top of exec()/ffprobe(). */
void pfiber_begin_call(void)
{
    pfiber_reset();
}

static void pfiber_ensure_main(void)
{
    if (!g_initialized)
        pfiber_reset();
}

/* Wake every fiber blocked on the given mutex/cond pointer. Extra mutex
 * wakeups are harmless: the loser re-blocks on its next check. cond_signal
 * wakes every waiter instead of one: FFmpeg's callers loop on their own
 * predicate, and a spurious wakeup is legal pthread_cond_wait behavior. */
static void pf_wake_waiters_on(void *ptr)
{
    for (int i = -1; i < PFIBER_MAX; i++) {
        pfiber_t *f = pfiber_at(i);
        if (f->state == PF_BLOCKED && f->wait_on == ptr) {
            f->wait_on = NULL;
            pf_unblock(f);
        }
    }
}

/* Bounds check on the asyncify stack, which has none of its own.
 *
 * A fiber's C frames are unwound onto this buffer when it is switched away
 * from. emscripten_fiber_swap writes each frame without comparing against the
 * end of the buffer, and -sSTACK_OVERFLOW_CHECK does not cover it because it
 * watches the C stack, a different allocation. An unwind deeper than the buffer
 * writes into whatever the heap put next, and the run misbehaves somewhere
 * unrelated: a hang, or a crash in unrelated code. This is the only place both
 * ends of the buffer are known.
 *
 * Called after a switch completes, so a reported overflow has already
 * happened. It reports, it does not prevent: the distance past the end is the
 * number needed to size the buffer.
 */
#ifndef PFIBER_JSPI
static void pf_check_asyncify_stack(pfiber_t *f)
{
    char *low = f->asyncify_stack;
    char *high = low + f->asyncify_stack_size;
    char *sp = (char *)f->ctx.asyncify_data.stack_ptr;

    if (sp >= low && sp <= high)
        return;

    char msg[256];
    snprintf(msg, sizeof(msg),
             "pthread-fiber: fiber %d unwound outside its %zu byte asyncify "
             "stack, stack pointer %p against buffer %p..%p.\n",
             pfiber_index_of(f), f->asyncify_stack_size,
             (void *)sp, (void *)low, (void *)high);
    pf_report_js(msg);
    abort();
}
#endif

/*
 * The scheduler. Called from every blocking point. On each pass:
 *  1. Free the stacks of any finished, detached fiber (here, never inside
 *     the exiting fiber, which must not free its own stack in use).
 *  2. Round-robin to the next PF_RUNNABLE fiber other than the current one.
 *  3. If one exists, switch to it.
 *  4. If none exists and the caller was only voluntarily yielding (still
 *     PF_RUNNABLE), just return.
 *  5. If none exists and the caller is genuinely blocked, spin until a
 *     deadline expires (pf_idle_wait), then retry. pf_idle_wait reports and
 *     aborts if nothing is runnable and no deadline is pending, so a real
 *     deadlock fails loudly instead of hanging.
 */
static pfiber_t *pfiber_pick(void)
{
    for (;;) {
        g_now_ms = pf_now_ms();
        pf_report_if_stalled(g_now_ms);

        for (int i = 0; i < PFIBER_MAX; i++) {
            pfiber_t *f = &g_table[i];
            if (f != g_current && f->state == PF_DONE && f->detached &&
                f->region) {
                free(f->region);
                f->region = NULL;
                f->c_stack = NULL;
                f->asyncify_stack = NULL;
                f->state = PF_FREE;
            }
        }

        /*
         * Expire any pthread_cond_timedwait whose deadline has passed. This
         * must happen in the scheduler, not just in cond_timedwait's own retry
         * loop: that loop only regains control when this function returns, and
         * the loop below only runs a fiber it finds PF_RUNNABLE. A fiber
         * blocked with a deadline would never be picked again once no other
         * fiber is runnable, since nothing marks it runnable. That was a st
         * core transcode hang: main's sch_wait() timedwait parked forever once
         * every worker fiber was also blocked.
         */
        for (int i = -1; i < PFIBER_MAX; i++) {
            pfiber_t *f = pfiber_at(i);
            if (f->state == PF_BLOCKED && f->has_deadline && g_now_ms >= f->deadline_ms) {
                f->wait_on = NULL;
                f->has_deadline = 0;
                f->woke_by_timeout = 1;
                pf_unblock(f);
            }
        }

        int total = PFIBER_MAX + 1; /* +1 for g_main */
        int start_lin = pfiber_index_of(g_current) + 1;
        pfiber_t *next = NULL;
        int lin = start_lin;
        for (int step = 0; step < total; step++) {
            lin = (lin + 1) % total;
            if (lin == start_lin)
                break;
            pfiber_t *cand = pfiber_at(lin - 1);
            if (cand->state == PF_RUNNABLE) {
                next = cand;
                break;
            }
        }

        if (next)
            return next;

        if (g_current->state == PF_RUNNABLE)
            return NULL;

        pf_idle_wait(0);
    }
}

#ifdef PFIBER_JSPI
/* A thread is a suspended wasm stack. bind.js queues the next thread to
 * start or resume once the current one has suspended or returned. */
EM_JS(void, pf_jspi_run, (pfiber_t *next, int start, void *top), {
  Module["pfiberRun"](next, start, top);
});

EM_ASYNC_JS(void, pf_jspi_switch,
            (pfiber_t *self, pfiber_t *next, int start, void *top), {
  await Module["pfiberSwitch"](self, next, start, top);
});

/* Starts or resumes next; a new thread starts on top of its own C stack. */
static void pfiber_enter_next(pfiber_t *prev, pfiber_t *next)
{
    int start = !next->started;
    void *top = next->c_stack + next->c_stack_size;
    next->started = 1;
    if (prev)
        pf_jspi_switch(prev, next, start, top);
    else
        pf_jspi_run(next, start, top);
}
#endif

static void pfiber_reschedule(void)
{
    pfiber_t *next = pfiber_pick();
    if (!next)
        return;

    g_switches++;
    g_last_switch_ms = g_now_ms;
    pfiber_t *prev = g_current;
    g_current = next;
#ifdef PFIBER_JSPI
    pfiber_enter_next(prev, next);
#else
    emscripten_fiber_swap(&prev->ctx, &next->ctx);
    /* Fix up the way back, for g_main only: it runs on the module stack,
     * which emscripten_fiber_init_from_current_context does not record in
     * g_main.ctx, so restoring from there leaves a fiber's bounds in force and
     * bind.js's stackRestore aborts. */
    if (prev == &g_main)
        emscripten_stack_set_limits(g_main_stack_base, g_main_stack_limit);
    else
        emscripten_stack_set_limits(prev->ctx.stack_base, prev->ctx.stack_limit);
    /* prev's unwind has just finished; its asyncify stack pointer is where
     * the unwind stopped. */
    pf_check_asyncify_stack(prev);
#endif
}

/* Entry point for every worker fiber. Never returns: a finished fiber has
 * nothing to return to, so it loops on the scheduler forever. state ==
 * PF_DONE keeps the scheduler from selecting it again. */
static void pfiber_trampoline(void *arg)
{
    pfiber_t *f = (pfiber_t *)arg;

    f->retval = f->start_routine(f->arg);
    f->state = PF_DONE;
    if (f->join_waiter) {
        pf_unblock(f->join_waiter);
        f->join_waiter = NULL;
    }

#ifdef PFIBER_JSPI
    /* Returning ends this thread's promise; the next one runs from a fresh
     * task, since this stack is about to be reaped. */
    pfiber_t *next = pfiber_pick();
    g_switches++;
    g_last_switch_ms = g_now_ms;
    g_current = next;
    pfiber_enter_next(NULL, next);
#else
    /* A fiber never joined or detached leaks its two stacks until the next
     * pfiber_reset() frees every table entry. That bounds the leak to one
     * exec(), and ffmpeg_sched joins all of its tasks. */
    for (;;)
        pfiber_reschedule();
#endif
}

#ifdef PFIBER_JSPI
/* Called from bind.js as a promising export, on the thread's own C stack. */
void pfiber_enter(pfiber_t *f)
{
    pfiber_trampoline(f);
}
#endif

int __wrap_pthread_create(pthread_t *thread, const pthread_attr_t *attr,
                           void *(*start_routine)(void *), void *arg)
{
    (void)attr;
    pfiber_ensure_main();

    pfiber_t *f = NULL;
    for (int i = 0; i < PFIBER_MAX; i++) {
        if (g_table[i].state == PF_FREE) {
            f = &g_table[i];
            break;
        }
    }
    if (!f) {
        char msg[160];
        snprintf(msg, sizeof(msg),
                 "pthread-fiber: all %d fibers are in use, so this thread "
                 "cannot be created.\n",
                 PFIBER_MAX);
        pf_report_js(msg);
        return EAGAIN;
    }

    char *region = malloc(PFIBER_REGION_SIZE + PFIBER_STACK_ALIGN - 1);
    if (!region) {
        char msg[160];
        snprintf(msg, sizeof(msg),
                 "pthread-fiber: out of memory for a fiber's %d byte region.\n",
                 PFIBER_REGION_SIZE);
        pf_report_js(msg);
        return EAGAIN;
    }
    char *c_stack = (char *)(((uintptr_t)region + PFIBER_STACK_ALIGN - 1) &
                              ~(uintptr_t)(PFIBER_STACK_ALIGN - 1));
    char *asyncify_stack = c_stack + PFIBER_STACK_SIZE;

    memset(f, 0, sizeof(*f));
    f->region = region;
    f->c_stack = c_stack;
    f->asyncify_stack = asyncify_stack;
    f->c_stack_size = PFIBER_STACK_SIZE;
    f->asyncify_stack_size = PFIBER_ASYNCIFY_STACK_SIZE;
    f->start_routine = start_routine;
    f->arg = arg;

#ifndef PFIBER_JSPI
    emscripten_fiber_init(&f->ctx, pfiber_trampoline, f, c_stack, PFIBER_STACK_SIZE,
                           asyncify_stack, PFIBER_ASYNCIFY_STACK_SIZE);
#endif
    f->state = PF_RUNNABLE;

    /* No swap now: fftools creates all its threads up front, then blocks, and
     * the new fiber gets a turn at that blocking point. */
    *thread = (pthread_t)(uintptr_t)f;
    return 0;
}

int __wrap_pthread_join(pthread_t thread, void **retval)
{
    pfiber_ensure_main();
    pfiber_t *f = (pfiber_t *)(uintptr_t)thread;

    f->join_waiter = g_current;
    pf_block(g_current);
    while (f->state != PF_DONE)
        pfiber_reschedule();
    pf_unblock(g_current);

    if (retval)
        *retval = f->retval;

    /* Safe here: we are not running on f's stack, we are the joiner. */
    free(f->region);
    f->region = NULL;
    f->c_stack = NULL;
    f->asyncify_stack = NULL;
    f->state = PF_FREE;
    return 0;
}

int __wrap_pthread_detach(pthread_t thread)
{
    pfiber_t *f = (pfiber_t *)(uintptr_t)thread;
    f->detached = 1;
    if (f->state == PF_DONE) {
        free(f->region);
        f->region = NULL;
        f->c_stack = NULL;
        f->asyncify_stack = NULL;
        f->state = PF_FREE;
    }
    return 0;
}

pthread_t __wrap_pthread_self(void)
{
    pfiber_ensure_main();
    return (pthread_t)(uintptr_t)g_current;
}

int __wrap_pthread_equal(pthread_t a, pthread_t b)
{
    return a == b;
}

int __wrap_pthread_once(pthread_once_t *once_control, void (*init_routine)(void))
{
    pfiber_ensure_main();

    /* A fiber arriving while the initializer runs must wait for it, as real
     * pthread_once does. The routines behind it (ff_h264_decode_init_vlc and
     * friends) fill in tables the first fiber is still writing, and with frame
     * threaded decoding more than one fiber is in the H.264 decoder at a time.
     *
     * "Running" is this file's own marker so it cannot collide with the 0 and 1
     * a real pthread_once uses. Nothing else looks at *once_control. */
    if (*once_control == PF_ONCE_RUNNING) {
        g_current->wait_on = once_control;
        pf_block(g_current);
        while (*once_control == PF_ONCE_RUNNING)
            pfiber_reschedule();
    }

    if (*once_control != PF_ONCE_DONE) {
        *once_control = PF_ONCE_RUNNING;
        init_routine();
        *once_control = PF_ONCE_DONE;
        pf_wake_waiters_on(once_control);
    }
    return 0;
}

static pf_mutex_t *pf_mutex_ensure(pthread_mutex_t *mutex)
{
    pf_mutex_t **slot = (pf_mutex_t **)(void *)mutex;
    if (!*slot || (*slot)->epoch != g_epoch) {
        /* Free the stale block, or an app that runs ffmpeg in a loop
         * accumulates one per mutex per call. */
        free(*slot);
        *slot = calloc(1, sizeof(pf_mutex_t));
        if (!*slot) {
            /* No error to return: FFmpeg ignores pthread_mutex_lock's return
             * value, and pthread_cond_wait cannot pass one on. */
            pf_report_js("pthread-fiber: out of memory for mutex state\n");
            abort();
        }
        (*slot)->epoch = g_epoch;
    }
    return *slot;
}

int __wrap_pthread_mutex_init(pthread_mutex_t *mutex, const pthread_mutexattr_t *attr)
{
    /* attr (e.g. PTHREAD_MUTEX_ERRORCHECK) is ignored: FFmpeg only relies on
     * it when ASSERT_LEVEL is enabled, which it is not here. */
    (void)attr;
    pf_mutex_t **slot = (pf_mutex_t **)(void *)mutex;
    *slot = calloc(1, sizeof(pf_mutex_t));
    if (*slot)
        (*slot)->epoch = g_epoch;
    return 0;
}

int __wrap_pthread_mutex_destroy(pthread_mutex_t *mutex)
{
    pf_mutex_t **slot = (pf_mutex_t **)(void *)mutex;
    free(*slot);
    *slot = NULL;
    return 0;
}

int __wrap_pthread_mutex_lock(pthread_mutex_t *mutex)
{
    pfiber_ensure_main();
    pf_mutex_t *m = pf_mutex_ensure(mutex);
    if (m->owner == g_current) {
        /* A non-recursive lock taken twice by one fiber can never be
         * satisfied: no other fiber can release it. av_log() holds a static
         * mutex, so a re-entrant log call would otherwise hang the core
         * silently. */
        char msg[256];
        snprintf(msg, sizeof(msg),
                 "pthread-fiber: fiber %d locked a mutex it already holds "
                 "(%p). The lock is not recursive, so this can never be "
                 "satisfied.\n",
                 pfiber_index_of(g_current), (void *)mutex);
        pf_report_js(msg);
        abort();
    }
    while (m->owner != NULL) {
        g_current->wait_on = (void *)mutex;
        pf_block(g_current);
        pfiber_reschedule();
        g_current->wait_on = NULL;
        pf_unblock(g_current);
        /* This loop hides a hang from the stall reports: every pass counts as
         * a switch, so a mutex held by a fiber that never releases it looks
         * like a busy pipeline and the switch-rate report does not fire. Count
         * the passes to make that case visible. */
        if (++g_mutex_spins % 1000000 == 0) {
            char msg[256];
            snprintf(msg, sizeof(msg),
                     "pthread-fiber: fiber %d has spun on mutex %p, held by "
                     "fiber %d, for %llu passes.\n",
                     pfiber_index_of(g_current), (void *)mutex,
                     m->owner ? pfiber_index_of(m->owner) : -1,
                     (unsigned long long)g_mutex_spins);
            pf_report_js(msg);
            pf_report_stall(pf_now_ms());
        }
    }
    m->owner = g_current;
    return 0;
}

int __wrap_pthread_mutex_trylock(pthread_mutex_t *mutex)
{
    pfiber_ensure_main();
    pf_mutex_t *m = pf_mutex_ensure(mutex);
    /* Non-recursive: a re-lock by the owner returns EBUSY like any contended
     * lock. FFmpeg does not rely on relocking. */
    if (m->owner != NULL)
        return EBUSY;
    m->owner = g_current;
    return 0;
}

int __wrap_pthread_mutex_unlock(pthread_mutex_t *mutex)
{
    pf_mutex_t *m = pf_mutex_ensure(mutex);
    m->owner = NULL;
    pf_wake_waiters_on((void *)mutex);
    return 0;
}

static pf_cond_t *pf_cond_ensure(pthread_cond_t *cond)
{
    pf_cond_t **slot = (pf_cond_t **)(void *)cond;
    if (!*slot || (*slot)->epoch != g_epoch) {
        free(*slot);
        *slot = calloc(1, sizeof(pf_cond_t));
        if (*slot)
            (*slot)->epoch = g_epoch;
    }
    return *slot;
}

int __wrap_pthread_cond_init(pthread_cond_t *cond, const pthread_condattr_t *attr)
{
    (void)attr;
    pf_cond_t **slot = (pf_cond_t **)(void *)cond;
    *slot = calloc(1, sizeof(pf_cond_t));
    if (*slot)
        (*slot)->epoch = g_epoch;
    return 0;
}

int __wrap_pthread_cond_destroy(pthread_cond_t *cond)
{
    pf_cond_t **slot = (pf_cond_t **)(void *)cond;
    free(*slot);
    *slot = NULL;
    return 0;
}

int __wrap_pthread_cond_wait(pthread_cond_t *cond, pthread_mutex_t *mutex)
{
    pfiber_ensure_main();
    pf_cond_ensure(cond);
    void *cond_ptr = (void *)cond;

    __wrap_pthread_mutex_unlock(mutex);
    g_current->wait_on = cond_ptr;
    pf_block(g_current);
    while (g_current->wait_on == cond_ptr)
        pfiber_reschedule();

    __wrap_pthread_mutex_lock(mutex);
    return 0;
}

int __wrap_pthread_cond_timedwait(pthread_cond_t *cond, pthread_mutex_t *mutex,
                                   const struct timespec *abstime)
{
    pfiber_ensure_main();
    pf_cond_ensure(cond);
    void *cond_ptr = (void *)cond;
    double deadline = (double)abstime->tv_sec * 1000.0 + (double)abstime->tv_nsec / 1e6;

    __wrap_pthread_mutex_unlock(mutex);
    g_current->wait_on = cond_ptr;
    g_current->has_deadline = 1;
    g_current->deadline_ms = deadline;
    g_current->woke_by_timeout = 0;
    pf_block(g_current);
    /* pf_idle_wait is what expires `deadline` when no other fiber is
     * runnable, so this loop cannot park forever. */
    while (g_current->wait_on == cond_ptr)
        pfiber_reschedule();
    g_current->has_deadline = 0;

    __wrap_pthread_mutex_lock(mutex);
    return g_current->woke_by_timeout ? ETIMEDOUT : 0;
}

int __wrap_pthread_cond_signal(pthread_cond_t *cond)
{
    pf_wake_waiters_on((void *)cond);
    return 0;
}

int __wrap_pthread_cond_broadcast(pthread_cond_t *cond)
{
    pf_wake_waiters_on((void *)cond);
    return 0;
}

int __wrap_sched_yield(void)
{
    pfiber_ensure_main();
    pfiber_reschedule();
    return 0;
}

int __wrap_usleep(unsigned usec)
{
    pfiber_ensure_main();
    double deadline = pf_now_ms() + (double)usec / 1000.0;
    while (pf_now_ms() < deadline) {
        pfiber_reschedule();
        if (pf_now_ms() < deadline)
            pf_idle_wait(deadline);
    }
    return 0;
}

int __wrap_nanosleep(const struct timespec *req, struct timespec *rem)
{
    pfiber_ensure_main();
    double deadline = pf_now_ms() + (double)req->tv_sec * 1000.0 +
                       (double)req->tv_nsec / 1e6;
    while (pf_now_ms() < deadline) {
        pfiber_reschedule();
        if (pf_now_ms() < deadline)
            pf_idle_wait(deadline);
    }
    if (rem) {
        rem->tv_sec = 0;
        rem->tv_nsec = 0;
    }
    return 0;
}
