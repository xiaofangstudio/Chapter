import json, urllib.request, websocket, sys, base64
port = int(sys.argv[1])
out = sys.argv[2]
pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
pages = [p for p in pages if p.get("type") == "page" and str(p.get("url", "")).startswith(("http://127.0.0.1","http://localhost"))] or pages
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)
ws.send(json.dumps({"id": 1, "method": "Page.captureScreenshot", "params": {"format": "png", "captureBeyondViewport": False}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        data = msg["result"]["data"]
        open(out, "wb").write(base64.b64decode(data))
        print("saved", out)
        break
