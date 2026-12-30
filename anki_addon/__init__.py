"""Keep the entire Anki reviewer native. The DSH plugin never opens the collection."""

import sys

if sys.platform == "win32":
    from aqt import gui_hooks
    from .dock import Dock

    _dock = Dock()
    gui_hooks.profile_did_open.append(_dock.start)
    gui_hooks.profile_will_close.append(_dock.stop)
    gui_hooks.sync_will_start.append(_dock.sync_start)
    gui_hooks.sync_did_finish.append(_dock.sync_finish)
    # Let an authenticated DSH request arrive during WebEngine initialization.
    # Normal desktop launches keep the usual profile_did_open lifecycle.
    if _dock.launch_token:
        _dock.listen()
