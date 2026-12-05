"""把 WebView 视口临时切成手机尺寸再截图，用来验收窄屏布局。

用法：python scripts\cdp-mobile-shot.py <port> <out.png> [width] [height]
只改视口（Emulation.setDeviceMetricsOverride），不动窗口本身；截完把覆盖清掉。
"""
import base64
import json
import sys
import urllib.request

import websocket

port = int(sys.argv[1])
out = sys.argv[2]
width = int(sys.argv[3]) if len(sys.argv) > 3 else 390
height = int(sys.argv[4]) if len(sys.argv) > 4 else 844

pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
pages = [p for p in pages if p.get("type") == "page"] or pages
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)

ws.send(json.dumps({
    "id": 1,
    "method": "Emulation.setDeviceMetricsOverride",
    "params": {"width": width, "height": height, "deviceScaleFactor": 2, "mobile": True},
}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        break

ws.send(json.dumps({"id": 2, "method": "Page.captureScreenshot", "params": {"format": "png", "captureBeyondViewport": False}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 2:
        open(out, "wb").write(base64.b64decode(msg["result"]["data"]))
        print("saved", out, f"({width}x{height})")
        break

ws.send(json.dumps({"id": 3, "method": "Emulation.clearDeviceMetricsOverride", "params": {}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 3:
        break
ws.close()
