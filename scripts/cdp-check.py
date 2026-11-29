import json, websocket
ws = websocket.create_connection("ws://127.0.0.1:9222/devtools/page/30CC7D742B261BB4BDB33B7D42F316E7", suppress_origin=True)
expr = """(() => ({
 pin: localStorage.getItem('chapter.pinnedBook'),
 cards: [...document.querySelectorAll('.book-card')].map(el => ({
   title: el.querySelector('.book-title')?.textContent?.trim(),
   tag: el.querySelector('.book-pin-tag')?.textContent?.trim() || '',
   path: el.getAttribute('data-path') || ''
 }))
}))()"""
ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True}}))
while True:
    msg = json.loads(ws.recv())
    if msg.get("id") == 1:
        print(json.dumps(msg, ensure_ascii=False, indent=2))
        break
