# PasteLayer for Zotero

**English** · [简体中文](README.zh-CN.md)

Paste a screenshot directly onto a PDF or a saved web page in Zotero. You can move it, stretch it, and export a copy with the image in place.

[Download PasteLayer 1.2.1](./PasteLayer.xpi?raw=true) · Tested on Windows with Zotero 10.0.11

## Install or update

1. Save **PasteLayer.xpi** to your computer.
2. In Zotero, open **Tools → Plugins**. Click the gear and choose **Install Plugin From File…**.
3. Select the XPI file. To update, repeat these steps with the new file. Updates are manual.

## Paste your first screenshot

1. Open a PDF or an HTML snapshot in Zotero. Click the page to focus the reader.
2. Press **Win + Shift + S** and capture part of your screen.
3. Point to where you want the image’s top-left corner and press **Ctrl + V**. Near the page edge, the image shifts inward to fit.

Click the image to show the blue handles. Zotero saves your changes when you release the mouse.

| To | Do this |
| --- | --- |
| Move the image | Drag the middle of the image. |
| Change only the width | Drag the left or right handle. The opposite edge stays put. |
| Change only the height | Drag the top or bottom handle. The opposite edge stays put. |
| Keep the current proportions | Drag the bottom-right corner. |
| Remove the image from the page | Click the red **×** or press **Delete** while the image is selected. |

If pasting does nothing, click the page to leave the search box or note editor. Use the main reading pane and copy the image itself. Copying a file name or link won’t work.

## Export a copy

Click **导出图片版** (Export with images) on the reader toolbar and choose a new file name. A PDF stays a PDF. A snapshot becomes an HTML file with the pasted images embedded. The export adds PasteLayer images only. Other Zotero annotations stay in Zotero.

Encrypted PDFs are unsupported. For snapshots, use a self-contained UTF-8 page. The exporter doesn’t bundle linked files. Images zoom with the page. On snapshots, PasteLayer tracks a nearby block when possible. Text wrapping inside that block can still shift individual lines. For older images, set zoom to 100% and drag the image into place once to save its anchor.

## Find your images on another computer

Install PasteLayer on both computers, enable Zotero data and file syncing, and download the attachments. Each image’s position and size are saved in a Zotero annotation. The picture is stored as a PNG attachment to a **PasteLayer** note. Keep that note and its attachment while you use the picture.

Removing an image from the page leaves the note as a backup. You can move it to the trash if you no longer need it. Local reopening has been tested. Sync between devices still needs verification.

## Build and tests

Run `pwsh -File ./build.ps1` with PowerShell 7 and Node.js. The bundled [pdf-lib](LICENSE.md) version is 1.17.1. See the [test report in Chinese](TESTING.md).
