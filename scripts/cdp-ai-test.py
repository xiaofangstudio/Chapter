import json, urllib.request, websocket, sys, time

port = 9223
pages = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json"))
pages = [p for p in pages if p.get("type") == "page"] or pages
ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], suppress_origin=True)

SRC = (
    "雨下了一整天，巷子里的水漫过石阶。小方站在屋檐下，手里的伞还没来得及撑开。"
    "远处有个人快步走来，脚下的水花溅得到处都是。他抬起头看了一眼天，嘴里嘟囔了一句什么。"
    "街口的灯亮起来，橘黄色的光落在水面上，晃得人有点发晕。"
    "他往前走了两步，又停下来，像是在等谁，又像是什么都没在等。"
)

style = sys.argv[1] if len(sys.argv) > 1 else "expand"
expand = float(sys.argv[2]) if len(sys.argv) > 2 else 4.0

js = """
(async()=>{
  const txt = %s;
  const t0 = Date.now();
  try {
    const r = await window.__TAURI_INTERNALS__.invoke('ai_rewrite', {text: txt, style: %s, hint: '', thinking: false, strength: 'mid', expand: %s});
    const base = txt.replace(/\\s/g,'').length;
    const out = r.replace(/\\s/g,'').length;
    const paras = r.split('\\n').filter(x=>x.trim());
    return JSON.stringify({ok:true, base, out, ratio:+(out/base).toFixed(2), ms:Date.now()-t0,
      paras: paras.length, leak:/本段是第|不要写括号|上一段的结尾是|不要复述上一段|接着往下写|紧接着往下写/.test(r),
      avg:+((out/paras.length).toFixed(1)), full:r});
  } catch(e) { return JSON.stringify({ok:false, err:String(e), ms:Date.now()-t0}); }
})()
""" % (json.dumps(SRC, ensure_ascii=False), json.dumps(style), json.dumps(expand))

ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": js, "returnByValue": True, "awaitPromise": True}}))
while True:
    m = json.loads(ws.recv())
    if m.get("id") == 1:
        val = m.get("result", {}).get("result", {}).get("value")
        if isinstance(val, str):
            try:
                d = json.loads(val)
                full = d.pop("full", "")
                print(json.dumps(d, ensure_ascii=False))
                print("-----")
                print(full)
            except Exception:
                print(val)
        else:
            print(json.dumps(m, ensure_ascii=False))
        break
