# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all

# Transcription runs in a separate worker executable (transcribe_worker.py,
# Qt-free) because loading Whisper/ctranslate2 inside the Qt process can
# crash natively. Both executables bundle the transcription engines:
# faster-whisper (+ctranslate2) for local files, yt-dlp for captions/audio.
_fw_datas, _fw_binaries, _fw_hidden = collect_all('faster_whisper')
_ct_datas, _ct_binaries, _ct_hidden = collect_all('ctranslate2')
_yt_datas, _yt_binaries, _yt_hidden = collect_all('yt_dlp')
_BINARIES = _fw_binaries + _ct_binaries + _yt_binaries
_HIDDEN = _fw_hidden + _ct_hidden + _yt_hidden

a = Analysis(
    ['main.py'],
    pathex=[],
    binaries=_BINARIES,
    datas=[('web', 'web')] + _fw_datas + _ct_datas + _yt_datas,
    hiddenimports=_HIDDEN,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='ThumbGrab',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

wa = Analysis(
    ['transcribe_worker.py'],
    pathex=[],
    binaries=_BINARIES,
    datas=_fw_datas + _ct_datas + _yt_datas,
    hiddenimports=_HIDDEN,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
wpyz = PYZ(wa.pure)

worker_exe = EXE(
    wpyz,
    wa.scripts,
    [],
    exclude_binaries=True,
    name='ThumbGrabTranscribeWorker',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    worker_exe,
    a.binaries,
    a.datas,
    wa.binaries,
    wa.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='ThumbGrab',
)
