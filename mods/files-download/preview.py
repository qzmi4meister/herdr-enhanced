"""Small, read-only OOXML previews. Never rewrite a document through this parser."""
import posixpath
from xml.etree import ElementTree as ET
from zipfile import ZipFile

MAX_ROWS, MAX_COLS = 150, 30


def read_xml(archive, member):
    if archive.getinfo(member).file_size > 16 * 1024 * 1024:
        raise ValueError("Document too large for preview. Use Edit.")
    data = archive.read(member)
    if b"<!DOCTYPE" in data.replace(b"\0", b"").upper():
        raise ValueError("Unsupported XML")
    try:
        root = ET.fromstring(data)
    except ET.ParseError as error:
        raise ValueError("Invalid document XML") from error
    for node in root.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    return root


def text(node):
    if node is None:
        return ""
    return "".join(t.text or "" for t in node.iter("t"))


def word(archive):
    body = read_xml(archive, "word/document.xml").find("body")
    if body is None:
        raise ValueError("No document body")
    lines = []
    for element in body:
        if element.tag == "p":
            lines.append(text(element))
        elif element.tag == "tbl":
            for row in element.findall("tr"):
                lines.append("  |  ".join(text(cell) for cell in row.findall("tc")))
    content = "\n".join(lines)
    return {"text": content[:100000], "limited": len(content) > 100000}


def column(ref):
    index = 0
    for letter in ref.upper():
        if not "A" <= letter <= "Z":
            break
        index = index * 26 + ord(letter) - 64
    return index - 1


def cell_value(cell, strings):
    kind = cell.get("t")
    value = cell.findtext("v") or ""
    if kind == "inlineStr":
        return text(cell.find("is"))
    if kind == "s" and value.isdigit() and int(value) < len(strings):
        return strings[int(value)]
    if not value and cell.findtext("f"):
        return "=" + cell.findtext("f")
    if kind == "b":
        return "TRUE" if value == "1" else "FALSE"
    return value


def workbook(archive):
    book = read_xml(archive, "xl/workbook.xml")
    rels = read_xml(archive, "xl/_rels/workbook.xml.rels")
    targets = {rel.get("Id"): rel.get("Target") for rel in rels
               if rel.get("Type", "").endswith("/worksheet") and rel.get("TargetMode") != "External"}
    strings = []
    if "xl/sharedStrings.xml" in archive.namelist():
        strings = [text(s) for s in read_xml(archive, "xl/sharedStrings.xml").findall("si")]
    sheets = []
    budget = 180000
    for sheet in book.findall("sheets/sheet"):
        if sheet.get("state", "visible") != "visible":
            continue
        rid = next((v for k, v in sheet.attrib.items() if k.endswith("}id")), None)
        if rid not in targets:
            continue
        if len(sheets) >= 12 or budget <= 0:
            return {"sheets": sheets, "limited": True}
        member = posixpath.normpath(posixpath.join("xl", targets[rid])).lstrip("/")
        root = read_xml(archive, member)
        rows = []
        width = 0
        limited = False
        for row in root.iterfind("sheetData/row"):
            if len(rows) >= MAX_ROWS or budget <= 0:
                limited = True
                break
            values = []
            for cell in row.findall("c"):
                i = column(cell.get("r", "")) if cell.get("r") else len(values)
                if not 0 <= i < MAX_COLS:
                    limited = True
                    continue
                value = cell_value(cell, strings)
                if len(value) > 300:
                    value = value[:299] + "…"
                    limited = True
                budget -= len(value) + 1
                values.extend([""] * (i + 1 - len(values)))
                values[i] = value
            if values:
                width = max(width, len(values))
                rows.append([row.get("r", str(len(rows) + 1)), *values])
        sheets.append({"name": sheet.get("name", "Sheet"), "rows": rows,
                       "width": width, "limited": limited})
    if not sheets:
        raise ValueError("No visible worksheets")
    return {"sheets": sheets}


def preview(path):
    with ZipFile(path) as archive:
        if path.suffix.lower() == ".docx":
            return word(archive)
        if path.suffix.lower() == ".xlsx":
            return workbook(archive)
    raise ValueError("No inline preview for this format")
