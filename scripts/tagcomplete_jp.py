"""sd-webui-tagcomplete-jp: standalone Danbooru tag autocomplete.

Serves data/tags.tsv to the JS frontend and registers settings.
No dependency on a1111-sd-webui-tagcomplete (disable that extension to
avoid double popups).
"""
import os

import gradio as gr
from fastapi import FastAPI
from fastapi.responses import FileResponse, PlainTextResponse

from modules import script_callbacks, shared

EXTENSION_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_FILE = os.path.join(EXTENSION_DIR, "data", "tags.tsv")


def on_app_started(_demo, app: FastAPI):
    @app.get("/tagcomplete-jp/tags.tsv")
    async def tags_tsv():
        if not os.path.isfile(DATA_FILE):
            return PlainTextResponse("tags.tsv not found", status_code=404)
        return FileResponse(
            DATA_FILE,
            media_type="text/tab-separated-values; charset=utf-8",
            headers={"Cache-Control": "no-cache"},
        )

    # Warn if the old tagcomplete extension is also installed: both would
    # show popups on the same textareas.
    extensions_dir = os.path.dirname(EXTENSION_DIR)
    if os.path.isdir(os.path.join(extensions_dir, "a1111-sd-webui-tagcomplete")):
        print(
            "[tagcomplete-jp] a1111-sd-webui-tagcomplete is also installed; "
            "disable it in the Extensions tab to avoid double popups."
        )


def on_ui_settings():
    section = ("tacjp", "Tag Autocomplete JP")
    shared.opts.add_option(
        "tacjp_enabled",
        shared.OptionInfo(True, "Enable Japanese/English tag autocomplete", section=section),
    )
    shared.opts.add_option(
        "tacjp_replace_underscore",
        shared.OptionInfo(
            True,
            "Insert tags with spaces instead of underscores",
            section=section,
        ),
    )
    shared.opts.add_option(
        "tacjp_usage_boost",
        shared.OptionInfo(
            True,
            "Boost frequently used tags (✨ mark, stored in browser localStorage)",
            section=section,
        ),
    )
    shared.opts.add_option(
        "tacjp_max_candidates",
        shared.OptionInfo(
            20, "Maximum number of candidates", gr.Slider,
            {"minimum": 5, "maximum": 50, "step": 1}, section=section,
        ),
    )
    shared.opts.add_option(
        "tacjp_min_chars",
        shared.OptionInfo(
            1, "Minimum characters before showing candidates", gr.Slider,
            {"minimum": 1, "maximum": 5, "step": 1}, section=section,
        ),
    )


script_callbacks.on_app_started(on_app_started)
script_callbacks.on_ui_settings(on_ui_settings)
