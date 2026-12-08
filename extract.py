import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}


def parse_docx(docx_path: Path) -> list[dict]:
    with zipfile.ZipFile(docx_path) as zf:
        root = ET.fromstring(zf.read("word/document.xml"))

    items = []
    for p in root.findall(".//w:p", NS):
        text = ""
        has_highlight = False
        for r in p.findall(".//w:r", NS):
            t = "".join(x.text or "" for x in r.findall(".//w:t", NS))
            text += t
            r_pr = r.find("w:rPr", NS)
            if r_pr is not None and r_pr.find("w:highlight", NS) is not None and t.strip():
                has_highlight = True
        text = re.sub(r"\s+", " ", text).strip()
        if text:
            items.append((text, has_highlight))

    questions = []
    current = None
    for text, highlighted in items:
        m_q = re.match(r"^Câu\s+(\d+)\s*:\s*(.*)$", text)
        m_opt = re.match(r"^([A-D])\.\s*(.*)$", text)
        m_exp = re.match(r"^Giải thích\s*:\s*(.*)$", text)

        if m_q:
            if current:
                questions.append(current)
            current = {
                "id": int(m_q.group(1)),
                "question": m_q.group(2).strip(),
                "options": {},
                "answer": "",
                "explanation": "",
            }
        elif m_opt and current is not None:
            letter = m_opt.group(1)
            current["options"][letter] = m_opt.group(2).strip()
            if highlighted:
                current["answer"] = letter
        elif m_exp and current is not None:
            current["explanation"] = m_exp.group(1).strip()

    if current:
        questions.append(current)

    return questions


def main():
    base_dir = Path(__file__).resolve().parent
    docx_path = base_dir / "400_Cau.docx"
    out_js = base_dir / "questions.js"

    questions = parse_docx(docx_path)
    assert len(questions) == 400, f"Expected 400 questions, got {len(questions)}"
    for q in questions:
        assert len(q["options"]) == 4, f"Question {q['id']} missing options"
        assert q["answer"] in ("A", "B", "C", "D"), f"Question {q['id']} missing answer"

    js_content = (
        "// Auto-generated from 400_Cau.docx by extract.py\n"
        "window.QUIZ_META = {\n"
        '  title: "Ngân hàng 400 câu hỏi trắc nghiệm Lịch sử Đảng Cộng sản Việt Nam",\n'
        '  subtitle: "Giải thích chi tiết bám sát Giáo trình Bộ GD&ĐT (2019)",\n'
        f"  total: {len(questions)}\n"
        "};\n"
        "window.QUESTIONS = "
        + json.dumps(questions, ensure_ascii=False, indent=2)
        + ";\n"
    )
    out_js.write_text(js_content, encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(f"Exported {len(questions)} questions to {out_js.name} ({out_js.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
