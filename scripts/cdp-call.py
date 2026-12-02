import json, sys, urllib.request, websocket

port = int(sys.argv[1])
method = sys.argv[2]
params = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
pages = [p for p in pages if p.get("type") == "page" and str(p.get("url", "")).startswith(("http://127.0.0.1", "http://localhost"))] or pages
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)
ws.send(json.dumps({"id": 1, "method": method, "params": params}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        print(json.dumps(msg, ensure_ascii=False)[:300])
        break
