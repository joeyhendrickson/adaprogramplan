#!/usr/bin/env python3
"""Generate accessible editable website from Keynote/PPTX export."""

import html
import json
from pathlib import Path

ROOT = Path(__file__).parent
SLIDES_JSON = ROOT / "exports" / "slides.json"
META_JSON = ROOT / "data" / "slide-meta.json"
IMAGES_DIR = ROOT / "assets" / "images"
OUTPUT = ROOT / "index.html"


def png_dimensions(path: Path) -> tuple[int, int]:
    with path.open("rb") as handle:
        handle.seek(16)
        width, height = int.from_bytes(handle.read(4), "big"), int.from_bytes(handle.read(4), "big")
    return width, height


def get_picture_shape(slide: dict) -> dict | None:
    return next((shape for shape in slide["shapes"] if shape.get("is_picture")), None)


def normalize_field(shape: dict, picture: dict | None) -> dict:
    if not picture:
        return shape

    left = picture["left_pct"]
    top = picture["top_pct"]
    width = picture["width_pct"]
    height = picture["height_pct"]

    return {
        "left_pct": (shape["left_pct"] - left) / width * 100,
        "top_pct": (shape["top_pct"] - top) / height * 100,
        "width_pct": shape["width_pct"] / width * 100,
        "height_pct": shape["height_pct"] / height * 100,
    }


def esc(value: str) -> str:
    return html.escape(value, quote=True)


def field_label(slide_num: int, slide_title: str, field_index: int, shape: dict) -> str:
    row_hint = f"vertical position {shape['top_pct']:.1f}%"
    col_hint = f"horizontal position {shape['left_pct']:.1f}%"
    return (
        f"Editable text field {field_index} on slide {slide_num}: {slide_title}. "
        f"Located at {col_hint}, {row_hint}."
    )


def build_editable_field(
    slide_num: int,
    slide_title: str,
    field_index: int,
    shape: dict,
    picture: dict | None,
) -> str:
    field_id = f"slide-{slide_num:02d}-field-{field_index:02d}"
    normalized = normalize_field(shape, picture)
    label = field_label(slide_num, slide_title, field_index, normalized)
    return f"""
      <div class="field-wrap" style="left:{normalized['left_pct']:.4f}%;top:{normalized['top_pct']:.4f}%;width:{normalized['width_pct']:.4f}%;height:{normalized['height_pct']:.4f}%;">
        <label class="visually-hidden" for="{field_id}">{esc(label)}</label>
        <textarea
          id="{field_id}"
          class="editable-field"
          name="{field_id}"
          rows="1"
          aria-label="{esc(label)}"
          placeholder="Enter text"
          data-storage-key="{field_id}"
        ></textarea>
      </div>"""


def build_slide_section(slide: dict, meta: dict) -> str:
    num = slide["num"]
    key = str(num)
    m = meta.get(key, {})
    title = m.get("title", slide.get("title", f"Slide {num}"))
    alt = m.get("alt", title)
    long_desc = m.get("longDescription", alt)
    audio_desc = m.get("audioDescription", long_desc)
    section_id = f"slide-{num:02d}"

    textboxes = [s for s in slide["shapes"] if s.get("is_textbox")]
    rectangles = [s for s in slide["shapes"] if s.get("text") == "" and s["name"] == "Rectangle" and not s.get("is_picture")]

    picture = get_picture_shape(slide)
    image_path = IMAGES_DIR / f"slide-{num:02d}.png"
    img_width, img_height = png_dimensions(image_path) if image_path.exists() else (1672, 941)

    fields_html = ""
    for idx, shape in enumerate(textboxes, 1):
        fields_html += build_editable_field(num, title, idx, shape, picture)

    for idx, shape in enumerate(rectangles, len(textboxes) + 1):
        fields_html += build_editable_field(num, title, idx, shape, picture)

    has_fields = bool(textboxes or rectangles)
    fields_note = (
        f'<p class="slide-note" id="{section_id}-fields-note">This slide contains {len(textboxes) + len(rectangles)} editable text fields overlaid on the visual. Tab through fields to enter or update content. Changes save automatically in your browser.</p>'
        if has_fields
        else ""
    )

    return f"""
    <section class="slide-section" id="{section_id}" aria-labelledby="{section_id}-heading">
      <div class="slide-header">
        <h2 id="{section_id}-heading">{esc(title)}</h2>
        <p class="slide-number" aria-hidden="true">Slide {num} of 16</p>
      </div>

      {fields_note}

      <figure class="slide-figure" role="group" aria-labelledby="{section_id}-heading" aria-describedby="{section_id}-long-desc">
        <div class="slide-canvas" data-slide="{num}" style="aspect-ratio: {img_width} / {img_height};">
          <img
            src="assets/images/slide-{num:02d}.png"
            alt="{esc(alt)}"
            class="slide-image"
            loading="{'eager' if num <= 2 else 'lazy'}"
            decoding="async"
            width="{img_width}"
            height="{img_height}"
          />
          <div class="field-layer" aria-hidden="false">
            {fields_html}
          </div>
        </div>
        <figcaption class="visually-hidden">{esc(alt)}</figcaption>
      </figure>

      <details class="accessibility-panel" id="{section_id}-details">
        <summary>Detailed description and audio description for {esc(title)}</summary>
        <div class="accessibility-panel-body">
          <h3 class="accessibility-subheading">Detailed description</h3>
          <p id="{section_id}-long-desc">{esc(long_desc)}</p>
          <h3 class="accessibility-subheading">Audio description</h3>
          <p id="{section_id}-audio-desc" class="audio-desc-text">{esc(audio_desc)}</p>
          <button
            type="button"
            class="btn btn-secondary audio-desc-btn"
            data-audio-target="{section_id}-audio-desc"
            aria-describedby="{section_id}-audio-desc"
          >
            Play audio description
          </button>
          <button type="button" class="btn btn-secondary stop-audio-btn" data-action="stop-audio">
            Stop audio
          </button>
        </div>
      </details>
    </section>"""


def build_nav(slides: list, meta: dict) -> str:
    items = []
    for slide in slides:
        num = slide["num"]
        title = meta.get(str(num), {}).get("title", slide.get("title", f"Slide {num}"))
        items.append(
            f'<li><a href="#slide-{num:02d}" class="nav-link">{num}. {esc(title)}</a></li>'
        )
    return "\n        ".join(items)


def build_html(slides: list, meta: dict) -> str:
    sections = "\n".join(build_slide_section(slide, meta) for slide in slides)
    nav = build_nav(slides, meta)

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CSCC Digital Accessibility &amp; WCAG 2.2 Program</title>
  <meta name="description" content="Columbus State Community College Digital Accessibility and WCAG 2.2 Program — accessible, editable program presentation.">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="assets/css/program.css">
  <script>
    (function () {{
      try {{
        if (sessionStorage.getItem("cscc-site-auth") === "1") {{
          document.documentElement.classList.add("site-unlocked");
        }}
      }} catch (error) {{
        // Ignore storage errors in restricted contexts.
      }}
    }})();
  </script>
</head>
<body>
  <div class="site-gate" id="site-gate" role="dialog" aria-modal="true" aria-labelledby="site-gate-title">
    <div class="site-gate-card">
      <p class="site-gate-org">Columbus State Community College</p>
      <h1 class="site-gate-title" id="site-gate-title">CSCC Digital Accessibility &amp; WCAG 2.2 Program</h1>
      <p class="site-gate-intro">Enter the access password to view this site.</p>
      <form class="site-gate-form" id="site-gate-form">
        <label class="site-gate-label" for="site-gate-password">Password</label>
        <input
          class="site-gate-input"
          type="password"
          id="site-gate-password"
          name="password"
          autocomplete="current-password"
          required
        >
        <p class="site-gate-error" id="site-gate-error" role="alert" hidden>Incorrect password. Please try again.</p>
        <button type="submit" class="btn btn-primary site-gate-submit">Enter site</button>
      </form>
    </div>
  </div>

  <div class="site-shell" id="site-shell" hidden aria-hidden="true">
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <header class="site-header" role="banner">
    <div class="header-inner">
      <div class="header-text">
        <p class="org-name">Columbus State Community College</p>
        <h1 class="site-title">CSCC Digital Accessibility &amp; WCAG 2.2 Program</h1>
      </div>
    </div>
    <div class="status-bar" id="status-bar">
      <div class="status-bar-inner">
        <button
          type="button"
          class="status-bar-toggle btn btn-header"
          id="status-bar-toggle"
          aria-expanded="true"
          aria-controls="status-bar-panel"
        >
          Hide controls
        </button>
        <div class="status-bar-panel is-open" id="status-bar-panel">
          <p class="status-chip latest-version" id="latest-version-label">Latest version loading…</p>
          <button type="button" class="btn btn-header status-chip-btn" id="history-open" aria-haspopup="dialog" aria-controls="history-dialog">
            Edit history
          </button>
          <p id="save-status" class="status-chip save-status" role="status" aria-live="polite" aria-atomic="true">
            Use Save to store a timestamped version in the shared edit history.
          </p>
          <button type="button" class="btn btn-primary status-chip-btn" id="save-version">Save</button>
        </div>
      </div>
    </div>
  </header>

  <dialog class="history-dialog" id="history-dialog" aria-labelledby="history-dialog-title">
    <div class="history-dialog-inner">
      <header class="history-dialog-header">
        <h2 id="history-dialog-title">Edit history</h2>
        <button type="button" class="btn btn-secondary history-close" id="history-close" aria-label="Close edit history">Close</button>
      </header>
      <p class="history-intro">
        All visitors share this edit log. Click Save to store a timestamped version, then open this panel to review or restore previous saves.
      </p>
      <div class="history-upload">
        <label class="upload-label" for="history-upload-input">Upload a previous version</label>
        <input type="file" id="history-upload-input" accept="application/json,.json">
        <button type="button" class="btn btn-secondary" id="history-upload-btn">Upload file</button>
      </div>
      <ol class="history-list" id="history-list" aria-live="polite" aria-relevant="additions removals">
        <li class="history-empty">Loading edit history…</li>
      </ol>
    </div>
  </dialog>

  <nav class="site-nav" aria-label="Presentation slides">
    <div class="nav-inner">
      <button type="button" class="nav-toggle" aria-expanded="true" aria-controls="slide-nav-list" id="nav-toggle">
        Hide slides
      </button>
      <ul class="nav-list is-open" id="slide-nav-list">
        {nav}
      </ul>
    </div>
  </nav>

  <main id="main-content" class="site-main" role="main">
    <div class="intro-block">
      <h2 class="intro-heading">Accessible editable program presentation</h2>
      <p>
        This website presents the ADA Compliance Program slides in an accessible format.
        Slides with timeline and detail overlays include editable text fields wherever the
        original presentation marked content as <strong>Text</strong>. Use Tab to move between
        fields. Each slide includes a detailed description and optional audio description.
      </p>
    </div>
    {sections}
  </main>

  <footer class="site-footer" role="contentinfo">
    <p>Columbus State Community College — Digital Accessibility Program</p>
    <p><small>Designed to meet WCAG 2.2 Level AA requirements including descriptive text alternatives and audio descriptions.</small></p>
  </footer>
  </div>

  <script src="assets/js/site-gate.js" defer></script>
  <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js"></script>
  <script src="assets/js/supabase-config.js"></script>
  <script src="assets/js/program.js" defer></script>
</body>
</html>
"""


def main():
    import subprocess
    import sys

    config_script = ROOT / "scripts" / "generate_config.py"
    if config_script.exists():
        subprocess.run([sys.executable, str(config_script)], check=True)

    slides = json.loads(SLIDES_JSON.read_text(encoding="utf-8"))
    meta = json.loads(META_JSON.read_text(encoding="utf-8"))
    OUTPUT.write_text(build_html(slides, meta), encoding="utf-8")
    print(f"Generated {OUTPUT}")


if __name__ == "__main__":
    main()
