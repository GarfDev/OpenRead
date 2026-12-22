"""One local synthetic UPP transfer per interval. Run in a loopback-only sandbox."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import signal
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
SDK = ROOT / 'packages/sdk-js/example.mjs'
HOST = ROOT / 'apps/host/target/debug/openread-host'
ADAPTER = HOST.with_name('sdk-loopback')
PLANS = {'smoke': (10, 2), 'month': (3600, 721)}
SHA = hashlib.sha256(b'Synthetic example.\n' * 30000).hexdigest()
EXPECTED = [
    'PASS signed signaling 20744 20745 20746 textSearch=1',
    'PASS ping lookup search lookup manifest piece piece piece 570000 bytes SHA-256 ' + SHA,
    'PASS revised ping, digest miss, manifest and pinned piece unavailable after withdrawal',
]
MAX_LOG = 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(65536), b''):
            h.update(block)
    return h.hexdigest()


def cpu():
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    return usage.ru_utime + usage.ru_stime


def exchange():
    baseline = cpu()
    # Separate process group so timeout also stops the adapter and synthetic host.
    with subprocess.Popen(['node', '--max-old-space-size=80', str(SDK)], cwd=ROOT,
                          env=dict(os.environ, OPENREAD_HOST=str(HOST)),
                          start_new_session=True, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True) as job:
        try:
            result = job.communicate(timeout=45)[0]
        except BaseException:
            try:
                os.killpg(job.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            raise
        require(job.returncode == 0 and result.splitlines() == EXPECTED,
                'SDK lookup, SHA or withdrawal failed')
    peak = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    rss = peak // (1048576 if sys.platform == 'darwin' else 1024)
    return dict(sha256=SHA, size=570000, withdrawal=True,
                childCpuMs=round((cpu() - baseline) * 1000), peakChildMiB=rss)


def check_sample(row, index, start, period):
    require(row['status'] == 'sample' and row['index'] == index, 'gap or interruption')
    due = start + index * period
    require(0 <= row['at'] - due <= 30 and 0 < row['end'] - row['at'] <= 46, 'missed time slot')
    require(abs(row['end'] - start - row['elapsed']) < 2, 'clock discontinuity')
    require(row['sha256'] == SHA and row['size'] == 570000 and row['withdrawal'] is True,
            'missing exchange evidence')
    require(0 <= row['childCpuMs'] < 8000 and 0 <= row['peakChildMiB'] < 256, 'resource budget')


def run(path, plan):
    period, count = PLANS[plan]
    pins = {str(p.relative_to(ROOT)): digest(p) for p in
            (HOST, ADAPTER, SDK, SDK.with_name('reader.js'), SDK.with_name('index.js'))}
    stop = Path(str(path) + '.stop')
    require(not stop.exists(), 'stop requested')
    with path.open('x', encoding='utf-8') as out:
        def record(**fields):
            require(out.tell() < MAX_LOG - 2048, 'journal limit')
            out.write(json.dumps(fields, separators=(',', ':')) + '\n')
            out.flush()
            os.fsync(out.fileno())

        signal.signal(signal.SIGTERM, signal.default_int_handler)
        start, mono = time.time(), time.monotonic()
        record(status='start', at=start, plan=plan, pins=pins,
               deadline=start + period * (count - 1) + 76, pid=os.getpid())
        try:
            for index in range(count):
                due = start + index * period
                while True:
                    require(not stop.exists(), 'stop requested')
                    require(abs(time.time() - start - (time.monotonic() - mono)) < 2, 'clock gap')
                    wait = due - time.time()
                    if wait <= 0:
                        break
                    time.sleep(min(wait, 60))
                require(time.time() - due <= 30, 'missed slot')
                require(all(digest(ROOT / p) == value for p, value in pins.items()), 'input changed')
                at = time.time()
                result = exchange()
                row = dict(status='sample', index=index, at=at, end=time.time(),
                           elapsed=time.monotonic() - mono, **result)
                check_sample(row, index, start, period)
                record(**row)
            record(status='complete', at=time.time())
        except BaseException as e:
            record(status='stopped', at=time.time(), reason=type(e).__name__)
            raise


def read(path):
    require(path.stat().st_size <= MAX_LOG, 'journal too large')
    start, *rows = map(json.loads, path.read_text().splitlines())
    require(start['status'] == 'start', 'start missing')
    period, count = PLANS[start['plan']]
    end = rows.pop() if rows and rows[-1]['status'] != 'sample' else None
    require(len(rows) <= count, 'extra samples')
    for i, row in enumerate(rows):
        check_sample(row, i, start['at'], period)
        if i:
            require(row['at'] >= rows[i - 1]['end'], 'overlap')
    state = end['status'] if end else 'incomplete'
    require(state in ('incomplete', 'complete', 'stopped'), 'bad status')
    if state == 'complete':
        require(len(rows) == count and rows[-1]['end'] <= end['at'] <= start['deadline'],
                'incomplete run')
    if not end and time.time() > start['at'] + len(rows) * period + 76:
        state = 'stale'
    print(json.dumps(dict(plan=start['plan'], state=state, verified=len(rows),
                          elapsed=rows[-1]['elapsed'] if rows else 0, deadline=start['deadline'])))
    return 0 if state == 'complete' else 2


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('mode', choices=['read', *PLANS])
    cli.add_argument('journal', type=Path)
    cli.add_argument('--local-only', action='store_true',
                     help='confirm an isolated loopback sandbox and disposable workspace')
    args = cli.parse_args()
    if args.mode != 'read':
        require(args.local_only, 'use an isolated sandbox and --local-only')
        run(args.journal, args.mode)
    sys.exit(read(args.journal))
