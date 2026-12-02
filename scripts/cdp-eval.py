import json, urllib.request, websocket, sys
port = int(sys.argv[2]) if len(sys.argv) > 2 else 9222
pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
pages = [p for p in pages if p.get("type") == "page" and str(p.get("url", "")).startswith(("http://127.0.0.1","http://localhost"))] or pages
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)
expr = sys.argv[1]
ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True, "awaitPromise": True}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        print(json.dumps(msg, ensure_ascii=False, indent=2))
        break
