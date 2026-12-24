"""Isolated transcription worker entry point (no Qt imports).

Usage: transcribe_worker.py --thumbgrab-transcribe-worker <job.json>
(built as ThumbGrabTranscribeWorker.exe by ThumbGrab.spec; in development
main.py spawns this script with the same flag.)
"""
import sys

from transcriber import TRANSCRIBE_WORKER_FLAG, _transcribe_worker_cli

if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == TRANSCRIBE_WORKER_FLAG:
        sys.exit(_transcribe_worker_cli(sys.argv[2]))
    print(f"Usage: {sys.argv[0]} {TRANSCRIBE_WORKER_FLAG} <job.json>", file=sys.stderr)
    sys.exit(2)
