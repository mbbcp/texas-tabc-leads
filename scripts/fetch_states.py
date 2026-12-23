#!/usr/bin/env python3
"""Fetch + normalize live liquor-license feeds for 10 states (stdlib only).

PRIVATE OUTPUT ONLY: writes full normalized rows (names, street addresses, phones)
to private/states/<ST>.json, which is git-ignored and never copied into dist/.
scripts/sync-states.mjs turns those rows into the redacted public summary.

Each state is fetched independently: a failure writes private/states/<ST>.error
and leaves any previous private/states/<ST>.json untouched, so one hiccup never
fails the whole daily build.

Usage: python3 scripts/fetch_states.py [--only TX,CA]
"""
import csv, html, io, json, os, re, sys, time, urllib.request, urllib.error, zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "private", "states")
UA = "Mozilla/5.0 (compatible; LiquorPermitLeads/2.0; +daily public-data sync)"


def get(url, tries=3, timeout=120):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read(), dict(r.headers)
        except Exception as e:  # noqa
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"fetch failed for {url}: {last}")


def clean(s):
    return re.sub(r"\s+", " ", str(s or "")).strip()


def title(s):
    s = clean(s)
    if not s:
        return ""
    t = s.lower().title()
    t = re.sub(r"\bMc([a-z])", lambda m: "Mc" + m.group(1).upper(), t)
    return t


def iso_date(v):
    """Return YYYY-MM-DD or '' for ISO, MM/DD/YYYY, 'Mon D,YYYY' inputs."""
    v = clean(v)
    if not v:
        return ""
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", v)
    if m:
        return m.group(0)
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", v)
    if m:
        return f"{m.group(3)}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
    for fmt in ("%b %d,%Y", "%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(v, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return ""


def sane_date(d, today):
    """Drop corrupt dates (e.g. Colorado issue_date values in the year 2262)."""
    if not d:
        return ""
    y = int(d[:4])
    if y < 1990 or d > today:
        return ""
    return d


def rec(id="", name="", dba="", address="", city="", county="", area="", ptype="", status="", date="", phone="", zip_=""):
    return {
        "id": clean(id), "name": clean(name), "dba": clean(dba), "address": clean(address),
        "city": clean(city), "county": clean(county), "area": clean(area or county or city),
        "permitType": clean(ptype), "status": clean(status), "date": date or "",
        "phone": clean(phone), "zip": clean(zip_),
    }


# ---------------- Texas (Socrata) ----------------
def fetch_tx(today):
    rows, off = [], 0
    while True:
        b, _ = get(f"https://data.texas.gov/resource/mxm5-tdpj.json?$limit=50000&$offset={off}&$order=application_id")
        batch = json.loads(b)
        rows += batch
        if len(batch) < 50000:
            break
        off += 50000
    out = []
    for r in rows:
        county = clean(r.get("county")) or ("Out of state" if r.get("state") and r.get("state") != "TX" else "Unknown")
        out.append(rec(r.get("application_id"), r.get("trade_name") or r.get("owner"), "", r.get("address"),
                       title(r.get("city")), title(county), title(county), r.get("license_type"),
                       r.get("applicationstatus"), iso_date(r.get("submission_date") or r.get("application_submission_date")),
                       "", r.get("zip")))
    return out, {"rawRows": len(rows)}


# ---------------- New York (Socrata) ----------------
def fetch_ny(today):
    b, _ = get("https://data.ny.gov/resource/f8i8-k2gm.json?$limit=50000")
    rows = json.loads(b)
    out = []
    for r in rows:
        county = clean(r.get("premises_county")) or "Unknown"
        code = clean(r.get("class"))
        desc = clean(r.get("description")) or "Unknown"
        ptype = f"{code} – {desc}" if code else desc
        out.append(rec(r.get("application_id"), r.get("legalname"), "", r.get("actual_address_of_premises"),
                       title(r.get("city")), county, county, ptype, r.get("status"), iso_date(r.get("received_date")),
                       "", r.get("zip_code")))
    return out, {"rawRows": len(rows)}


# ---------------- California (ZIP of CSV, title on line 1, header line 2) ----------------
def fetch_ca(today):
    b, h = get("https://www.abc.ca.gov/wp-content/uploads/DailyExport-CSV.zip")
    z = zipfile.ZipFile(io.BytesIO(b))
    name = [n for n in z.namelist() if n.lower().endswith(".csv")][0]
    text = z.read(name).decode("utf-8-sig", errors="replace")
    lines = text.splitlines()
    title_line = lines[0]
    reader = csv.DictReader(io.StringIO("\n".join(lines[1:])))
    by_file = {}
    raw = 0
    pend_rows = 0
    for r in reader:
        raw += 1
        r = {clean(k): clean(v) for k, v in r.items() if k is not None}
        if r.get("Type Status") != "PEND":
            continue
        pend_rows += 1
        if r.get("Lic or App") != "APP":
            continue
        fn = r.get("File Number", "")
        e = by_file.get(fn)
        if e is None:
            by_file[fn] = {"row": r, "types": [r.get("License Type", "")]}
        elif r.get("License Type", "") not in e["types"]:
            e["types"].append(r.get("License Type", ""))
    out = []
    for fn, e in by_file.items():
        r = e["row"]
        types = sorted(t.zfill(2) for t in e["types"] if t)
        county = title(r.get("Prem County"))
        out.append(rec(fn, r.get("Primary Name"), r.get("DBA Name"), r.get("Prem Addr 1"), title(r.get("Prem City")),
                       county, county or "No premises county", "Type " + " + ".join(types) if types else "Unknown",
                       "Pending application", "", "", r.get("Prem Zip")))
    meta = {"rawRows": raw, "pendingTypeRows": pend_rows, "uniqueApplications": len(out),
            "fileHeader": clean(title_line), "lastModified": h.get("Last-Modified", "")}
    return out, meta


# ---------------- Virginia (XLSX, header on row 4) ----------------
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def xlsx_rows(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        t = ET.fromstring(z.read("xl/sharedStrings.xml"))
        for si in t.iter(NS + "si"):
            shared.append("".join(x.text or "" for x in si.iter(NS + "t")))
    sheets = sorted(n for n in z.namelist() if n.startswith("xl/worksheets/sheet"))
    t = ET.fromstring(z.read(sheets[0]))

    def col(ref):
        n = 0
        for ch in ref:
            if ch.isalpha():
                n = n * 26 + ord(ch.upper()) - 64
        return n - 1

    def val(c):
        v = c.find(NS + "v")
        if c.get("t") == "s" and v is not None:
            return shared[int(v.text)]
        if c.get("t") == "inlineStr":
            return "".join(x.text or "" for x in c.iter(NS + "t"))
        return v.text if v is not None else ""

    for row in t.iter(NS + "row"):
        d = {}
        for c in row.findall(NS + "c"):
            d[col(c.get("r", ""))] = val(c)
        yield int(row.get("r", "0")), d


def fetch_va(today):
    b, h = get("https://salicenseeexport.blob.core.windows.net/export/LicenseSearchReport.xlsx")
    rows = list(xlsx_rows(b))
    hdr_row = next((d for n, d in rows if n == 4), None)
    if not hdr_row:
        raise RuntimeError("VA XLSX: header row 4 not found")
    hdr = {k: clean(v) for k, v in hdr_row.items()}
    if "RECORD TYPE" not in hdr.values():
        raise RuntimeError("VA XLSX: unexpected header row")
    run_as = ""
    for n, d in rows:
        if n == 2:
            run_as = clean(" ".join(d.values()))
    out, apps, raw = [], 0, 0
    for n, d in rows:
        if n <= 4:
            continue
        raw += 1
        r = {hdr.get(k, str(k)): clean(v) for k, v in d.items()}
        rtype = r.get("RECORD TYPE", "")
        if not rtype.endswith("Application"):
            continue
        apps += 1
        st = (r.get("BEER/WINE STATUS", "") + " " + r.get("MIXED BEVERAGE STATUS", "")).strip()
        if "Pending" not in st:
            continue
        county = r.get("COUNTY", "")
        county = re.sub(r"\s+County$", " County", county)
        status = "Pending Hearing" if "Pending Hearing" in st else "Pending"
        out.append(rec(r.get("LICENSE #"), r.get("FACILITY OR ESTABLISHMENT NAME") or r.get("COMPANY / APPLICANT NAME"),
                       r.get("COMPANY / APPLICANT NAME"), r.get("ADDRESS"), title(r.get("CITY")), county,
                       county or "Unknown / out of state", rtype.replace(" Application", ""), status, "",
                       r.get("ESTABLISHMENT PHONE #") or r.get("COMPANY PHONE #"), r.get("ZIP")))
    return out, {"rawRows": raw, "applicationRows": apps, "runAs": run_as, "lastModified": h.get("Last-Modified", "")}


# ---------------- Pennsylvania (CSV) ----------------
def fetch_pa(today):
    b, _ = get("https://www.plcbplus.pa.gov/pub/LicenseExport.aspx")
    text = b.decode("utf-8-sig", errors="replace")
    if not text.lstrip().startswith("LID"):
        raise RuntimeError("PA export did not return the license CSV")
    rows = list(csv.DictReader(io.StringIO(text)))
    out = []
    for r in rows:
        if clean(r.get("Status")) != "Pending":
            continue
        county = re.sub(r"\s+County$", "", clean(r.get("County")))
        muni = re.sub(r"\s+(City|Borough|Twp|Township)$", "", clean(r.get("Municipality")))
        out.append(rec(r.get("LID"), r.get("Premises") or r.get("Licensee"), r.get("Licensee"), r.get("Premises Address"),
                       title(muni), title(county), title(county) or "Unknown", r.get("License Type"), "Pending", "",
                       "", ""))
    return out, {"rawRows": len(rows)}


# ---------------- Connecticut (Socrata) ----------------
def ct_town(r):
    c = clean(r.get("permit_city"))
    if not c:
        bs = clean(r.get("backer_state")).upper()
        if bs in ("CT", "CONNECTICUT", ""):
            c = clean(r.get("backer_city"))
        else:
            return "Out of state / not listed"
    c = re.sub(r"\s*,?\s*(ct|conn\.?|connecticut)$", "", c, flags=re.I).strip()
    return title(c) or "Not listed"


def fetch_ct(today):
    b, _ = get("https://data.ct.gov/resource/gwv2-eswx.json?$where=status='PENDING'&$limit=50000")
    rows = json.loads(b)
    out = []
    for r in rows:
        if clean(r.get("status")).upper() != "PENDING":
            continue
        town = ct_town(r)
        cred = clean(r.get("credential"))
        prefix = cred.split(".")[0] if cred else "Unknown"
        addr = clean(r.get("permit_address")) or clean(r.get("backer_address"))
        out.append(rec(cred, r.get("dba") or r.get("backer"), r.get("backer"), addr, town, "", town, prefix,
                       clean(r.get("reason")) or "Pending", "", "", r.get("permit_zip") or r.get("backer_zip")))
    return out, {"rawRows": len(rows)}


# ---------------- Indiana (Tableau CSV export) ----------------
def fetch_in(today):
    b, _ = get("https://datavizpublic.in.gov/views/ActiveFacilitiesforexport/ActiveFacilitiesATC.csv")
    rows = list(csv.DictReader(io.StringIO(b.decode("utf-8-sig", errors="replace"))))
    rows = [{clean(k): v for k, v in r.items() if k is not None} for r in rows]
    out = []
    for r in rows:
        st = clean(r.get("License Status"))
        if st not in ("Pending Application", "Transfer Pending"):
            continue
        county = clean(r.get("County"))
        out.append(rec(r.get("License No."), r.get("DBA") or r.get("Name"), r.get("Name"), r.get("Address"),
                       title(r.get("City")), county, county or "Unknown", r.get("License Type"), st,
                       iso_date(r.get("Date This Status")), r.get("Phone #"), r.get("Zip")))
    return out, {"rawRows": len(rows)}


# ---------------- Washington (HTML report) ----------------
def fetch_wa(today):
    b, _ = get("https://licensinginfo.lcb.wa.gov/EntireStateWeb.asp", timeout=240)
    s = b.decode("utf-8", errors="replace")
    a = s.find("NEW LICENSE APPLICATIONS")
    e = s.find("RECENTLY APPROVED LICENSES")
    if a < 0:
        raise RuntimeError("WA report: NEW LICENSE APPLICATIONS section not found")
    sec = s[a:e if e > a else len(s)]
    recs = []
    for bl in re.split(r"<tbody", sec)[1:]:
        d = {}
        for k, v in re.findall(r"<td[^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>", bl, re.S):
            k = clean(html.unescape(re.sub("<[^>]+>", "", k)).replace("\xa0", " ")).lstrip("\\").strip().rstrip(":").strip()
            v = clean(html.unescape(re.sub("<[^>]+>", "", v)).replace("\xa0", " "))
            if k:
                d[k] = v
        if d:
            recs.append(d)
    out, cannabis = [], 0
    for d in recs:
        at = d.get("Application Type", "")
        if at not in ("NEW APPLICATION", "ASSUMPTION"):
            continue
        lt = d.get("License Type", "")
        if "CANNABIS" in lt.upper():
            cannabis += 1
            continue
        loc = d.get("Business Location") or d.get("New Business Location") or ""
        city = ""
        m = re.search(r",\s*([^,]+?),\s*WA\b", loc)
        if m:
            city = title(m.group(1))
        street = loc.split(",")[0] if loc else ""
        name = d.get("Business Name") or d.get("New Business Name") or d.get("Current Business Name") or ""
        primary = lt.split(";")[0].strip() or "Unknown"
        out.append(rec(d.get("License Number"), name, "", street, city, "", city or "Unknown", primary, at,
                       iso_date(d.get("Notification Date")), d.get("Contact Phone"), ""))
    return out, {"sectionRecords": len(recs), "cannabisExcluded": cannabis,
                 "errorBanner": "known data transfer issue" in s}


# ---------------- Colorado (Socrata, newly issued) ----------------
def fetch_co(today):
    b, _ = get("https://data.colorado.gov/resource/htyp-tqzh.json?$limit=50000")
    rows = json.loads(b)
    out, excluded = [], 0
    for r in rows:
        lt = clean(r.get("license_type"))
        low = lt.lower()
        if "tob" in low or "special event" in low or "festival" in low:
            excluded += 1
            continue
        city = title(r.get("city"))
        out.append(rec(r.get("license_number"), r.get("doing_business_as") or r.get("licensee_name"), r.get("licensee_name"),
                       r.get("street_address"), city, "", city or "Unknown", lt, "Recently approved (issued)",
                       sane_date(iso_date(r.get("issue_date")), today), "", r.get("zip")))
    return out, {"rawRows": len(rows), "tobaccoOrEventExcluded": excluded}


# ---------------- Missouri (Socrata, newly issued) ----------------
def fetch_mo(today):
    b, _ = get("https://data.mo.gov/resource/dymb-xy5c.json?$limit=50000")
    rows = json.loads(b)
    out, excluded = [], 0
    for r in rows:
        if clean(r.get("current_status")).lower() != "active":
            excluded += 1
            continue
        county = title(clean(r.get("county")))
        county = county.replace("St. Louis", "St. Louis").replace("St Louis", "St. Louis")
        addr = clean(f"{clean(r.get('street_number'))} {clean(r.get('street'))}")
        out.append(rec(r.get("license_number"), r.get("dbaname") or r.get("licensee"), r.get("licensee"), addr,
                       title(r.get("city")), county, county or "Unknown", r.get("license_type"),
                       clean(r.get("current_status")) or "Issued", sane_date(iso_date(r.get("original_date")), today),
                       "", r.get("zip_code")))
    return out, {"rawRows": len(rows), "closedOrInactiveExcluded": excluded}


FETCHERS = {"TX": fetch_tx, "NY": fetch_ny, "CA": fetch_ca, "VA": fetch_va, "PA": fetch_pa,
            "CT": fetch_ct, "IN": fetch_in, "WA": fetch_wa, "CO": fetch_co, "MO": fetch_mo}


def main():
    only = None
    if "--only" in sys.argv:
        only = set(sys.argv[sys.argv.index("--only") + 1].upper().split(","))
    os.makedirs(OUT, exist_ok=True)
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    results = {}
    for st, fn in FETCHERS.items():
        if only and st not in only:
            continue
        err_path = os.path.join(OUT, f"{st}.error")
        try:
            rows, meta = fn(today)
            if not rows:
                raise RuntimeError("0 rows after filtering; refusing to overwrite last-known-good data")
            payload = {"state": st, "fetchedAt": datetime.now(timezone.utc).isoformat(), "meta": meta, "rows": rows}
            tmp = os.path.join(OUT, f"{st}.json.tmp")
            with open(tmp, "w") as f:
                json.dump(payload, f)
            os.replace(tmp, os.path.join(OUT, f"{st}.json"))
            if os.path.exists(err_path):
                os.remove(err_path)
            results[st] = {"ok": True, "rows": len(rows), "meta": meta}
            print(f"[{st}] ok: {len(rows)} rows {json.dumps(meta)[:200]}")
        except Exception as e:  # noqa
            with open(err_path, "w") as f:
                f.write(str(e))
            results[st] = {"ok": False, "error": str(e)}
            print(f"[{st}] FAILED: {e}")
    with open(os.path.join(OUT, "_fetch-report.json"), "w") as f:
        json.dump({"at": datetime.now(timezone.utc).isoformat(), "results": results}, f, indent=2)


if __name__ == "__main__":
    main()
