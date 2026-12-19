import re, sys, pathlib
G = pathlib.Path(sys.argv[1]); OUT = pathlib.Path(sys.argv[2])
def body(n):
    t = (G/f"pg{n}.txt").read_text(encoding="utf-8-sig").replace("\r\n","\n")
    s = t.index("*** START"); s = t.index("\n", s)+1
    e = t.index("*** END")
    return t[s:e]
def paras(t):
    ps = [re.sub(r"\s+"," ",p).strip() for p in re.split(r"\n\s*\n", t)]
    return [p.replace("_","") for p in ps if p]
def take(ps, start_pat, target):
    i = next(k for k,p in enumerate(ps) if re.search(start_pat, p))
    out=[]; n=0
    for p in ps[i:]:
        out.append(p); n+=len(p)
        if n>=target: break
    return "\n\n".join(out)
specs = {
 "pride_ch1": (1342, r"^It is a truth universally acknowledged", 6500),
 "holmes_bohemia": (1661, r"^To Sherlock Holmes she is always", 6500),
 "mobydick_loomings": (2701, r"^Call me Ishmael", 6500),
}
for name,(n,pat,tgt) in specs.items():
    txt = take(paras(body(n)), pat, tgt)
    (OUT/f"{name}.txt").write_text(txt)
    print(name, len(txt), len(txt.split()))
