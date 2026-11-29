import json, urllib.request, websocket, sys
port = int(sys.argv[1])
expr = sys.argv[2]
pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)
ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True, "awaitPromise": True}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        print(json.dumps(msg, ensure_ascii=False, indent=2))
        break
