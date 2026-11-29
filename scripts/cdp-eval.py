import json, urllib.request, websocket, sys
pages = json.load(urllib.request.urlopen("http://127.0.0.1:9222/json"))
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)
expr = sys.argv[1]
ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True, "awaitPromise": True}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        print(json.dumps(msg, ensure_ascii=False, indent=2))
        break
