"""Create an evidence-linked local index from one WeFlow export."""
import html
import json
import os
import re
import subprocess
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit, parse_qsl, urlencode
from urllib.request import build_opener, HTTPRedirectHandler, Request

RULES = {
    "招聘": r"招聘|诚聘|急聘|招募|招工|招人|招.{0,4}(工程师|业务员|实习生)|岗位[：:]|求推荐或自荐",
    "需求": r"求推荐|求购|寻找.{0,12}(供应商|合作|资源)|希望.{0,12}合作|寻求合作|求职|有工作机会.{0,12}留意|需要.{0,8}(供应商|货源)|承接需求",
    "简历": r"简历|个人履历|应聘材料",
    "其他有价值信息": r"峰会|邀请函|报名.{0,8}(截止|入口)|线下.{0,8}(交流|活动)|课程导师|会议主题|培训课程|征集公告",
}
URL = re.compile(r'https?://[^\s<>"，。]+')
HAN = r"\u3400-\u9fff"

class ArticleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.text = []
    def handle_starttag(self, tag, attrs):
        if tag == "div" and (self.depth or dict(attrs).get("id") == "js_content"):
            self.depth += 1
    def handle_endtag(self, tag):
        if self.depth and tag == "div":
            self.depth -= 1
        if self.depth and tag in {"p", "section", "br"}:
            self.text.append("\n")
    def handle_data(self, value):
        if self.depth:
            self.text.append(value)

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def article(url):
    try:
        u = urlsplit(url)
    except ValueError:
        return ""
    if u.scheme != "https" or u.netloc.lower() != "mp.weixin.qq.com" or not re.fullmatch(r"/s(?:/[\w-]+)?", u.path):
        return ""
    query = urlencode([(k,v) for k,v in parse_qsl(u.query) if k in {"__biz","mid","idx","sn"}])
    clean = "https://mp.weixin.qq.com" + u.path + ("?" + query if query else "")
    try:
        with build_opener(NoRedirect()).open(Request(clean), timeout=4) as response:
            parser = ArticleText()
            parser.feed(response.read(2_000_000).decode("utf-8", "replace"))
            return "".join(parser.text).strip()[:30000]
    except (ValueError, OSError):
        return ""

def ocr(image):
    cache = image.with_suffix(image.suffix + ".ocr.txt")
    if cache.exists():
        return cache.read_text(encoding="utf-8")
    script = Path(__file__).with_name("ocr.ps1").read_text(encoding="utf-8")
    result = subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",script],
                            env={**os.environ,"ARCHIVE_OCR_IMAGE":str(image)}, capture_output=True,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=90)
    if result.returncode:
        raise RuntimeError("Windows OCR 未能读取图片")
    value = re.sub("(?<=["+HAN+"]) +(?=["+HAN+"])", "", result.stdout.decode("utf-8-sig").strip())
    if value:
        cache.write_text(value,encoding="utf-8")
    return value

def write_index(out, rows, group, *, main_file="index.html", recognize_images=True,
                fetch_articles=True, progress=None):
    entries, issues = [], []
    for pos, row in enumerate(rows):
        if progress:
            progress("insights", pos, len(rows))
        body = row["body"]
        evidence = [("链接卡片" if "[链接]" in body else "原文", body.split("\n引用：")[0])]
        urls = list(dict.fromkeys(row["links"] + URL.findall(body)))
        for url in urls if fetch_articles else []:
            if not re.match(r"^https://mp\.weixin\.qq\.com/s(?:[/?.#]|$)", url, re.I):
                continue
            if (value := article(url)):
                evidence.append(("文章正文",value))
            else:
                issues.append((row["index"],"链接仅据消息中的标题和摘要"))
        for part in row["parts"]:
            if part["media"] == "image" and part["file"] and recognize_images:
                try:
                    value = ocr(out / part["file"])
                except (OSError, RuntimeError, subprocess.SubprocessError, UnicodeError):
                    value = ""
                if value:
                    evidence.append(("图片 OCR",value))
                else:
                    issues.append((row["index"],"图片文字需人工查看"))
            elif part["kind"] == "audio" and part["file"] and part["note"] and not part["note"].startswith(("转写失败","未识别","语音已保留")):
                evidence.append(("语音转写",part["note"]))
            elif part["note"]:
                issues.append((row["index"],part["note"]))
        found = {}
        for source, value in evidence:
            for line in value.splitlines():
                for cat, rule in RULES.items():
                    if re.search(rule, line) and not re.search(r"不(再)?招聘|取消招聘|提供招聘信息", line):
                        found.setdefault(cat, []).append((source,line.strip()))
        if found:
            for source,value in evidence:
                for line in value.splitlines():
                    if "招聘" in found and re.search(r"经理$|主管$|所长$|招聘.{0,6}名|薪资|转正|联系方式|联系人|区域[：:]|学历|岁及以下",line.strip()):
                        found["招聘"].append((source,line.strip()))
            entries.append(dict(group=group, **row, categories=list(found), matches=found, evidence=evidence, urls=urls))
    # Collect later remarks in a single backwards pass over long conversations.
    by_index = {e["index"]: e for e in entries}
    later = {}
    for row in reversed(rows):
        if row["index"] in by_index:
            by_index[row["index"]]["followups"] = list(reversed(later.get(row["sender"], ())))
        if re.search(r"临时.{0,4}调整|取消|延期|招满|已截止|目前还没失业", row["body"]):
            later.setdefault(row["sender"], []).append(
                {k: row[k] for k in ("index", "message_id", "name", "time", "body")})
    payload = dict(group=group,items=entries,review=issues)
    (out/"信息线索.json").write_text(json.dumps(payload,ensure_ascii=False,indent=2),encoding="utf-8")
    e = html.escape
    page = ['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>群聊信息清单</title><style>body{font:16px/1.65 system-ui;max-width:900px;margin:2em auto;padding:0 1em}article{border-top:1px solid #ccc;padding:1em 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:85%;max-height:450px}button{padding:.5em;margin:.25em}button[aria-pressed=true]{background:#254e40;color:white}</style>',f'<h1>{e(group)} · 信息清单</h1><a href="{e(main_file, quote=True)}">查看全部聊天</a><p>按消息列出候选线索。识别内容可在原消息详情中核对。</p><nav>']
    for cat in ["全部",*RULES]:
        count = sum(cat=="全部" or cat in x["categories"] for x in entries)
        page.append(f'<button data-filter="{cat}">{cat}（{count}）</button>')
    page.append("</nav>")
    for x in entries:
        tags = " ".join(x["categories"])
        page.append(f'<article data-tags="{tags}"><b>{tags}</b>　{e(x["name"])}（{x["name_source"]}） · {e(x["time"])} · #{x["index"]}')
        for source,line in dict.fromkeys(tuple(pair) for pairs in x["matches"].values() for pair in pairs):
            page.append(f'<p>{e(source)} · {e(line[:450])}</p>')
        page.append(f'<details><summary>对应原消息与识别内容</summary><p>消息 ID {e(x["message_id"] or "未提供")}</p><pre>{e(x["body"])}</pre>')
        for source,value in x["evidence"][1:]:
            page.append(f'<h4>{e(source)}</h4><pre>{e(value)}</pre>')
        for p in x["parts"]:
            src=e(p["file"],quote=True)
            if src and p["kind"]=="img": page.append(f'<a href="{src}"><img loading="lazy" src="{src}"></a>')
            if src and p["kind"]=="audio":
                if src.endswith((".amr", ".silk")):
                    page.append(f'<a download href="{src}">查看原始语音文件</a>')
                else:
                    page.append(f'<audio controls src="{src}"></audio>')
        for u in x["urls"]:
            page.append(f'<p><a href="{e(u,quote=True)}" rel="noreferrer">打开原链接</a></p>')
        page.append("</details>")
        for follow in x["followups"]:
            page.append(f'<p>同一发送人后续消息（关联待核） · #{follow["index"]} · {e(follow["name"])} · {e(follow["time"])} · {e(follow["body"])}</p>')
        page.append("</article>")
    page.append("<details><summary>需要复核的来源</summary>"+"".join(f'<p>#{i} {e(msg)}</p>' for i,msg in issues)+"</details>")
    page.append("""<script>const buttons=document.querySelectorAll('button');for(const b of buttons)b.onclick=()=>{for(const c of buttons)c.setAttribute('aria-pressed',c===b);for(const a of document.querySelectorAll('article'))a.hidden=b.dataset.filter!=='全部'&&!a.dataset.tags.split(' ').includes(b.dataset.filter)};buttons[0].click()</script></html>""")
    (out/"信息清单.html").write_text("".join(page),encoding="utf-8")
    return issues
