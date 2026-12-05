import json, urllib.request, websocket, sys, time

port = int(sys.argv[3]) if len(sys.argv) > 3 else 9223
pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
pages = [p for p in pages if p.get("type") == "page"] or pages
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)

expr = sys.argv[1]
ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True, "awaitPromise": True}}))
mid = 0
while not mid:
    m = json.loads(ws.recv())
    if m.get("id") == 1:
        mid = 1
        val = m.get("result", {}).get("result", {}).get("value")
        print("RECT:", json.dumps(val, ensure_ascii=False))
        rect = val

if not rect:
    sys.exit(1)
x = rect["x"]
y = rect["y"]
ws.send(json.dumps({"id": 2, "method": "Input.dispatchMouseEvent", "params": {"type": "mouseMoved", "x": x, "y": y}}))
ws.send(json.dumps({"id": 3, "method": "Input.dispatchMouseEvent", "params": {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1}}))
ws.send(json.dumps({"id": 4, "method": "Input.dispatchMouseEvent", "params": {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1}}))
time.sleep(0.6)
probe = sys.argv[2]
ws.send(json.dumps({"id": 5, "method": "Runtime.evaluate", "params": {"expression": probe, "returnByValue": True, "awaitPromise": True}}))
while True:
    m = json.loads(ws.recv())
    if m.get("id") == 5:
        print("AFTER:", json.dumps(m.get("result", {}).get("result", {}).get("value"), ensure_ascii=False))
        break
