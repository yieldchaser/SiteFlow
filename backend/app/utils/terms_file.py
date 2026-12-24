"""Pull plain text out of an uploaded terms & conditions file."""
import io
import zipfile
from xml.etree import ElementTree

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_MAX_XML = 10 * 1024 * 1024
_MAX_PAGES = 30


class TermsFileError(ValueError):
    """Message is shown to the user as is."""


def _docx(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        # Read with a cap: the declared size in a crafted zip can lie.
        with zf.open("word/document.xml") as fh:
            xml = fh.read(_MAX_XML + 1)
    if len(xml) > _MAX_XML or b"<!DOCTYPE" in xml:
        raise TermsFileError("Could not read this Word file. Please paste the text instead.")
    lines, number = [], 0
    for para in ElementTree.fromstring(xml).iter(_W + "p"):
        text = "".join(
            node.text or "" if node.tag == _W + "t" else " " if node.tag == _W + "tab" else ""
            for node in para.iter()
        ).strip()
        if not text:
            continue
        # Word keeps automatic list numbers outside the text; put them back.
        if para.find(f"{_W}pPr/{_W}numPr") is not None:
            number += 1
            text = f"{number}. {text}"
        lines.append(text)
    return "\n".join(lines)


def _pdf(data: bytes) -> str:
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    return "\n".join((page.extract_text() or "") for page in reader.pages[:_MAX_PAGES])


def extract_terms_text(filename: str, data: bytes) -> str:
    name = filename.lower()
    try:
        if data.startswith(b"%PDF"):
            text = _pdf(data)
        elif name.endswith(".docx"):
            text = _docx(data)
        elif name.endswith(".txt"):
            text = data.decode("utf-8-sig", "replace")
        else:
            raise TermsFileError("Please upload a Word (.docx), PDF or text file")
    except TermsFileError:
        raise
    except Exception:
        raise TermsFileError("Could not read this file. Please paste the text instead.")
    text = "\n".join(line.strip() for line in text.splitlines() if line.strip())
    if not text:
        raise TermsFileError("No text found. If this is a scanned copy, please type or paste the terms.")
    return text
