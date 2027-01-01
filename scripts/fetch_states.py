#!/usr/bin/env python3
"""Fetch + normalize live liquor-license feeds for 18 states (stdlib only).

PRIVATE OUTPUT ONLY: writes full normalized rows (names, street addresses, phones)
to private/states/<ST>.json, which is git-ignored and never copied into dist/.
scripts/sync-states.mjs turns those rows into the redacted public summary.

Each state is fetched independently: a failure writes private/states/<ST>.error
and leaves any previous private/states/<ST>.json untouched, so one hiccup never
fails the whole daily build.

Usage: python3 scripts/fetch_states.py [--only TX,CA]
"""
import base64, csv, gzip, html, http.cookiejar, io, json, os, re, subprocess, sys, tempfile, time, urllib.parse, urllib.request, urllib.error, uuid, zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta, date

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
        addr = clean(r.get("Premises Address"))
        zm = re.search(r",\s*[^,]+?\s+[A-Z]{2}\s+(\d{5}(?:-\d{4})?)\s*$", addr)
        zipc = zm.group(1) if zm else ""
        if zm:
            addr = addr[:zm.start()].strip()
        out.append(rec(r.get("LID"), r.get("Premises") or r.get("Licensee"), r.get("Licensee"), addr,
                       title(muni), title(county), title(county) or "Unknown", r.get("License Type"), "Pending", "",
                       "", zipc))
    return out, {"rawRows": len(rows)}


# ---------------- Connecticut (Socrata) ----------------
def ct_town(r):
    c = clean(r.get("permit_city"))
    if c and clean(r.get("permit_state")).upper() not in ("CT", "CONN", "CONN.", "CONNECTICUT", ""):
        return "Out of state / not listed"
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


# ---------------- Florida (DBPR retail extract, newly issued) ----------------
FL_COUNTIES = ["Alachua","Baker","Bay","Bradford","Brevard","Broward","Calhoun","Charlotte",
"Citrus","Clay","Collier","Columbia","Miami-Dade","DeSoto","Dixie","Duval","Escambia",
"Flagler","Franklin","Gadsden","Gilchrist","Glades","Gulf","Hamilton","Hardee","Hendry",
"Hernando","Highlands","Hillsborough","Holmes","Indian River","Jackson","Jefferson",
"Lafayette","Lake","Lee","Leon","Levy","Liberty","Madison","Manatee","Marion","Martin",
"Monroe","Nassau","Okaloosa","Okeechobee","Orange","Osceola","Palm Beach","Pasco",
"Pinellas","Polk","Putnam","St. Johns","St. Lucie","Santa Rosa","Sarasota","Seminole",
"Sumter","Suwannee","Taylor","Union","Volusia","Wakulla","Walton","Washington"]
FL_COUNTY_BY_CODE = {str(i + 11): c for i, c in enumerate(FL_COUNTIES)}

def fetch_fl(today):
    """Newly issued = Original Licensure Date within 90 days (renewals keep the
    original date). DBPR extract refreshes weekly. daily.csv is NOT snapshotted."""
    days = 90
    today_d = date.fromisoformat(today)
    cutoff = (today_d - timedelta(days=days)).isoformat()
    b, h = get("https://www2.myfloridalicense.com/sto/file_download/extracts/bd4006lic.csv", timeout=180)
    rows = list(csv.DictReader(io.StringIO(b.decode("utf-8-sig", errors="replace"))))
    if not rows or "Original Licensure Date" not in rows[0]:
        raise RuntimeError("FL DBPR extract: unexpected header")
    out = []
    excluded = {"noOriginalDate": 0, "outsideWindow": 0, "notCurrentOrTemp": 0, "notActiveSecondary": 0}
    for r in rows:
        orig = iso_date(r.get("Original Licensure Date"))
        if not orig:
            excluded["noOriginalDate"] += 1; continue
        if orig < cutoff or orig > today:
            excluded["outsideWindow"] += 1; continue
        if clean(r.get("Primary Status")) not in ("20", "21"):
            excluded["notCurrentOrTemp"] += 1; continue
        if clean(r.get("Secondary Status")) != "20":
            excluded["notActiveSecondary"] += 1; continue
        county = FL_COUNTY_BY_CODE.get(clean(r.get("Location County")), "")
        series, modifier = clean(r.get("Series")), clean(r.get("Modifier"))
        ptype = series + (f" {modifier}" if modifier else "")
        status = "Recently issued (temporary)" if clean(r.get("Primary Status")) == "21" else "Recently issued"
        addr = clean(" ".join([clean(r.get("Location Address 1")), clean(r.get("Location Address 2"))]))
        out.append(rec(r.get("License Number"), title(r.get("DBA")) or title(r.get("Owner Name")),
                       title(r.get("Owner Name")), title(addr), title(r.get("Location City")),
                       county, county or title(r.get("Location City")), ptype, status, orig,
                       "", clean(r.get("Location ZIP"))[:5]))
    out.sort(key=lambda x: x["date"], reverse=True)
    return out, {"rawRows": len(rows), "windowDays": days, "cutoff": cutoff,
                 "excluded": excluded, "lastModified": h.get("Last-Modified", ""),
                 "cadence": "DBPR extract refreshed weekly"}

# ---------------- Ohio (DOLC Power BI public report, pending) ----------------
OH_INFO_PAGE = ("https://com.ohio.gov/divisions-and-programs/liquor-control/"
                "renewal-existing-permit-info/guides-and-resources/liquor-control-information")
OH_API_HOST = "https://wabi-us-gov-virginia-api.analysis.usgovcloudapi.net"
OH_KEEP_GROUPS = {"Retailer/Restaurant/Bar", "Manufacturer", "Add-on"}
OH_KEEP_SUBMISSIONS = {"New", "Transfer of Owner", "Transfer of Location",
                       "Transfer of Owner and Location"}
OH_ADDON_ONLY = {"D-6", "Duplicate Bar"}
OH_CHECKPOINT = os.path.join(OUT, "oh-checkpoint.json")

def _oh_http(url, body=None, key=None, tries=6):
    last = None
    for i in range(tries):
        try:
            headers = {"User-Agent": UA, "Accept": "application/json", "Accept-Encoding": "gzip"}
            if key:
                headers.update({"X-PowerBI-ResourceKey": key,
                                "Content-Type": "application/json;charset=UTF-8",
                                "Origin": "https://app.powerbigov.us",
                                "Referer": "https://app.powerbigov.us/",
                                "ActivityId": str(uuid.uuid4()), "RequestId": str(uuid.uuid4())})
            req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                         headers=headers, method="POST" if body is not None else "GET")
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            return data
        except Exception as e:  # endpoint intermittently drops connections (rate limit)
            last = e; time.sleep(5 * (i + 1))
    raise RuntimeError(f"OH fetch failed {url}: {last}")

def _oh_discover():
    html_text = _oh_http(OH_INFO_PAGE).decode("utf-8", "replace")
    tokens = re.findall(r'app\.powerbigov\.us/view\?r=([A-Za-z0-9_\-=]+)', html_text)
    if not tokens:
        raise RuntimeError("OH: no Power BI report token on official page")
    # All report links share the DOLC Public Data Model; a given report's
    # anonymous grant can be exhausted (404/dropped), so try tokens in order
    # (All permits first) until one resolves.
    last = None
    for token in tokens:
        try:
            info = json.loads(base64.b64decode(token + "=" * (-len(token) % 4)))
            key = info["k"]
            models = json.loads(_oh_http(f"{OH_API_HOST}/public/reports/modelsAndExploration?preferReadOnlySession=true", key=key, tries=2))
            model = models["models"][0]
            break
        except Exception as e:
            last = e
    else:
        raise RuntimeError(f"OH: no report token resolved: {last}")
    return key, model["id"], {"modelName": model.get("displayName"),
                              "lastRefreshTime": model.get("LastRefreshTime"),
                              "nextRefreshTime": model.get("NextRefreshTime")}

def _oh_col(a, p): return {"Column": {"Expression": {"SourceRef": {"Source": a}}, "Property": p}, "Name": f"{a}.{p}"}
def _oh_eq(a, p, v):
    return {"Condition": {"Comparison": {"ComparisonKind": 0,
            "Left": {"Column": {"Expression": {"SourceRef": {"Source": a}}, "Property": p}},
            "Right": {"Literal": {"Value": f"'{v}'"}}}}}
def _oh_ge(a, p, v):
    return {"Condition": {"Comparison": {"ComparisonKind": 2,
            "Left": {"Column": {"Expression": {"SourceRef": {"Source": a}}, "Property": p}},
            "Right": {"Literal": {"Value": f"datetime'{v}'"}}}}}

def _oh_query(key, model_id, selects, froms, where, count=200, restart=None):
    q = {"Version": 2, "From": froms, "Select": selects, "Where": where}
    window = {"Count": count}
    if restart: window["RestartTokens"] = restart
    body = {"version": "1.0.0", "cancelQueries": [], "modelId": model_id,
            "queries": [{"Query": {"Commands": [{"SemanticQueryDataShapeCommand": {
                "Query": q, "Binding": {"Primary": {"Groupings": [{"Projections": list(range(len(selects)))}]},
                "DataReduction": {"DataVolume": 4, "Primary": {"Window": window}}, "Version": 1}}}]},
                "QueryId": "", "ApplicationContext": {"DatasetId": "", "Sources": [{"ReportId": ""}]}}]}
    return json.loads(_oh_http(f"{OH_API_HOST}/public/reports/querydata?synchronous=true", body=body, key=key))

def _oh_decode(resp, names):
    ds = resp["results"][0]["result"]["data"]["dsr"]["DS"][0]
    dicts = ds.get("ValueDicts", {})
    rows, prev, schema = [], [None] * len(names), None
    for item in ds["PH"][0]["DM0"]:
        if "S" in item: schema = item["S"]
        if "C" not in item and any(k.startswith("G") for k in item):
            row = [item.get(f"G{i}") for i in range(len(names))]
            for i, v in enumerate(row):
                dn = schema[i].get("DN") if schema and i < len(schema) else None
                if dn and isinstance(v, int): row[i] = dicts[dn][v]
            prev = row[:]; rows.append(dict(zip(names, row))); continue
        c, r, nul, ci, row = item.get("C", []), item.get("R", 0), item.get("Ø", 0), 0, []
        for i in range(len(names)):
            if nul >> i & 1: val = None
            elif r >> i & 1: val = prev[i]
            else:
                v = c[ci]; ci += 1
                dn = schema[i].get("DN") if schema and i < len(schema) else None
                if dn and isinstance(v, int): v = dicts[dn][v]
                val = v
            row.append(val)
        prev = row[:]; rows.append(dict(zip(names, row)))
    return rows, ds.get("RT")

OH_FROMS = [{"Name": "x", "Entity": "Permit Transaction", "Type": 0},
            {"Name": "a", "Entity": "Account", "Type": 0},
            {"Name": "c", "Entity": "Permit Class Type", "Type": 0},
            {"Name": "s", "Entity": "Permit Status", "Type": 0},
            {"Name": "t", "Entity": "Permit Submission Type", "Type": 0},
            {"Name": "h", "Entity": "Permit Header", "Type": 0},
            {"Name": "p", "Entity": "Parent Account", "Type": 0}]
OH_SELECTS = [_oh_col("h", "Permit Number"), _oh_col("a", "Account Name"), _oh_col("p", "Account Name"),
              _oh_col("a", "Address 1 Street 1"), _oh_col("a", "Address 1 City"), _oh_col("a", "Address 1 County"),
              _oh_col("a", "Address 1 PostalCode"), _oh_col("c", "Permit Class"), _oh_col("c", "Class Group"),
              _oh_col("s", "Permit Status Reason"), _oh_col("t", "Submission Type"),
              _oh_col("x", "Submitted Date"), _oh_col("h", "Current Stage")]
OH_NAMES = ["permit", "account", "parent", "addr", "city", "county", "zip", "class",
            "group", "reason", "submission", "submitted", "stage"]

def fetch_oh(today, max_pages=120, since_days=540):
    """Pending New + owner/location transfers. Checkpoint under private/states/
    (gitignored) enables resume after rate-limit drops; removed on success.
    Registered last in FETCHERS so a slow/failed OH pull never blocks others;
    main() failure isolation keeps last-known-good OH.json."""
    key, model_id, meta = _oh_discover()
    meta.update({"resourceKeyDiscoveredLive": True, "modelId": model_id})
    raw, pages, truncated = [], 0, False
    resume_sub, resume_restart = None, None
    if os.path.exists(OH_CHECKPOINT):
        try:
            ck = json.load(open(OH_CHECKPOINT))
            if isinstance(ck, dict) and ck.get("submission") in OH_KEEP_SUBMISSIONS:
                raw, resume_sub, resume_restart = ck["raw"], ck["submission"], ck["restart"]
                meta["resumedFromCheckpointRows"] = len(raw)
        except Exception:
            pass
    submissions = sorted(OH_KEEP_SUBMISSIONS)
    if resume_sub in submissions:
        submissions = submissions[submissions.index(resume_sub):]
    since = (datetime.now(timezone.utc) - timedelta(days=since_days)).strftime("%Y-%m-%dT00:00:00")
    os.makedirs(OUT, exist_ok=True)
    for submission in submissions:
        restart = resume_restart if submission == resume_sub else None
        while pages < max_pages:
            resp = _oh_query(key, model_id, OH_SELECTS, OH_FROMS,
                             [_oh_eq("s", "Public Status", "Pending"), _oh_eq("t", "Submission Type", submission),
                              _oh_ge("x", "Submitted Date", since)],
                             count=200, restart=restart)
            rows, restart = _oh_decode(resp, OH_NAMES)
            raw += rows; pages += 1
            with open(OH_CHECKPOINT, "w") as f:
                json.dump({"raw": raw, "submission": submission, "restart": restart}, f)
            if not restart or len(rows) < 200:
                break
            time.sleep(2.5)  # pace: anonymous grant rate-limits
        else:
            truncated = True
        time.sleep(2.5)
    meta.update({"sinceDays": since_days, "pages": pages, "rawPermitClassRows": len(raw), "truncated": truncated})
    by_key, excluded = {}, {}
    for r in raw:
        if r["submission"] not in OH_KEEP_SUBMISSIONS:
            excluded[r["submission"] or "none"] = excluded.get(r["submission"] or "none", 0) + 1; continue
        if r["group"] not in OH_KEEP_GROUPS:
            excluded[f"group:{r['group']}"] = excluded.get(f"group:{r['group']}", 0) + 1; continue
        submitted = ""
        if isinstance(r["submitted"], (int, float)) and r["submitted"] > 0:
            submitted = datetime.fromtimestamp(r["submitted"] / 1000, timezone.utc).strftime("%Y-%m-%d")
        k = (clean(r["permit"]), submitted, r["submission"])
        e = by_key.setdefault(k, {"row": r, "classes": [], "submitted": submitted})
        if r["class"] and r["class"] not in e["classes"]:
            e["classes"].append(r["class"])
    out, addon_only = [], 0
    for (permit, submitted, submission), e in by_key.items():
        classes = sorted(e["classes"])
        if classes and set(classes) <= OH_ADDON_ONLY:
            addon_only += 1  # existing venue adding Sunday/duplicate-bar only
            continue
        r = e["row"]
        county = title(r["county"])
        status = ("Pending — new application" if submission == "New"
                  else f"Pending — {submission.lower()}")
        if r["reason"] and r["reason"] not in ("Submitted",):
            status += f" ({r['reason']})"
        # Account = trade name; Parent Account = legal owner (dba field)
        out.append(rec(permit, title(r["account"]) or title(r["parent"]), title(r["parent"]),
                       title(r["addr"]), title(r["city"]),
                       county, county or title(r["city"]), " + ".join(classes),
                       status, submitted, "", clean(r["zip"])[:5]))
    out.sort(key=lambda x: x["date"], reverse=True)
    meta["excluded"] = excluded
    meta["addonOnlyExcluded"] = addon_only
    if not truncated and os.path.exists(OH_CHECKPOINT):
        os.remove(OH_CHECKPOINT)
    return out, meta


# ---------------- North Carolina (ABC Permittee Search, pending) ----------------
NC_BASE = "https://abc2.nc.gov"
NC_VENUE_TYPES = {
    "AD": "Brown Bagging Bar", "AE": "Brewery",
    "AJ": "On-Premises Malt Beverage", "AK": "Off-Premises Malt Beverage",
    "AL": "On-Premises Unfortified Wine", "AM": "Off-Premises Unfortified Wine",
    "AN": "On-Premises Fortified Wine", "AO": "Off-Premises Fortified Wine",
    "AP": "Brown Bagging Restaurant (small)", "AQ": "Brown Bagging Restaurant (large)",
    "AS": "Brown Bagging Private Club",
    "AY": "Mixed Beverages Restaurant", "AZ": "Mixed Beverages Private Club",
    "BC": "Unfortified Winery", "BD": "Fortified Winery", "BE": "Limited Winery",
    "BF": "Distillery", "BN": "Mixed Beverages Convention Center",
    "BO": "Mixed Beverages Community Theater", "BP": "Brown Bagging Community Theater",
    "BT": "Mixed Beverages Sports Club", "BU": "Mixed Beverages Nonprofit Organization",
    "BV": "Mixed Beverages Political Organization", "CF": "Brown Bagging Veterans Organization",
    "CD": "On-Premises Brew", "CW": "Mixed Beverages Tourism Resort",
    "CY": "Mixed Beverages Hotel", "CZ": "Mixed Beverages Residential Private Club",
    "DA": "Mixed Beverages Tourism ABC Establishment", "DB": "Wine Shop",
    "DC": "On-Premises Winemaking", "DE": "Mixed Beverages Historic ABC Establishment",
    "DI": "Mixed Beverage Distillery", "DJ": "Malt Beverage Shop",
    "DL": "Mixed Beverage Brewery", "DM": "Mixed Beverage Winery",
    "DZ": "Mixed Beverages Bar", "EP": "Common Area Entertainment",
    "MS": "Mobile Bar Services", "SV": "Mixed Beverages Sports and Entertainment Venue",
    "YO": "BYOB",
}
NC_NAME_TO_CODE = {v: k for k, v in NC_VENUE_TYPES.items()}
NC_PRIORITY = ["DZ","AY","AZ","CY","CW","CZ","DA","DE","DI","DL","DM","SV","BN","BO",
               "BT","BU","BV","CF","AD","AP","AQ","AS","BP","AJ","AL","AN","CD","DC",
               "AE","BF","BC","BD","BE","DB","DJ","AK","AM","AO","EP","MS","YO"]
NC_DETAIL_CACHE = os.path.join(OUT, "nc-detail-cache.json")

def _nc_client():
    return urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def _nc_fetch(opener, url, data=None, timeout=90):
    headers = {"User-Agent": UA}
    body = None
    if data is not None:
        headers["Referer"] = NC_BASE + "/Search/Permit"
        body = urllib.parse.urlencode(data, doseq=True).encode()
    req = urllib.request.Request(url, data=body, headers=headers)
    with opener.open(req, timeout=timeout) as r:
        return r.read()

def _nc_detail(page):
    def cl(s):
        return clean(html.unescape(re.sub(r"<[^>]+>", " ", s or "")))
    fields = {}
    for label, val in re.findall(r'<div class="col-4">([^<]+)</div>\s*<div class="col-8">(.*?)</div>', page, re.S):
        fields[label.strip().rstrip(":")] = cl(val)
    permits = []
    m = re.search(r'Application Permits.*?<table.*?</thead>\s*<tbody>(.*?)</tbody>', page, re.S)
    if m:
        for row in re.findall(r'<tr[^>]*>(.*?)</tr>', m.group(1), re.S):
            cells = [cl(c) for c in re.findall(r'<td[^>]*>(.*?)</td>', row, re.S)]
            if len(cells) >= 4:
                permits.append({"type": cells[0], "status": cells[1], "issued": cells[2],
                                "expires": cells[3], "extended": cells[4] if len(cells) > 4 else ""})
    return fields, permits

def fetch_nc(today, max_age_days=180):
    """Business Status 'New (Pending)' (detail: Pending-Temporary), venue types
    only. Type-filtered POST is required: pending-only statewide times out on
    the stale one-time-event backlog. Detail pages carry phone/type/date;
    cached under private/ (gitignored) so daily runs fetch only new ids."""
    today_d = date.fromisoformat(today)
    opener = _nc_client()
    form = _nc_fetch(opener, NC_BASE + "/Search/Permit").decode("utf-8", "ignore")
    type_ids, status_ids = {}, {}
    for m in re.finditer(r'<select[^>]*name="(PermitSearchPermitTypes|PermitSearchBusinessStatus)"[^>]*>(.*?)</select>', form, re.S):
        for val, label in re.findall(r'<option[^>]*value="([^"]*)"[^>]*>([^<]*)</option>', m.group(2)):
            label = clean(html.unescape(label))
            if m.group(1) == "PermitSearchPermitTypes":
                mm = re.match(r'([A-Z]{2}) - (.+)', label)
                if mm: type_ids[mm.group(1)] = val
            else:
                status_ids[label] = val
    pending_id = status_ids.get("New (Pending)")
    if not pending_id:
        raise RuntimeError("NC: 'New (Pending)' status not on official search form")
    venue_ids = [type_ids[c] for c in NC_VENUE_TYPES if c in type_ids]
    if len(venue_ids) < 30:
        raise RuntimeError(f"NC: only {len(venue_ids)} venue permit types matched form")
    post = [("PermitSearchBusinessStatus", pending_id), ("PermitSearchBulkPermitType", "-1")] + \
           [("PermitSearchPermitTypes", i) for i in venue_ids]
    results = _nc_fetch(opener, NC_BASE + "/Search/PermitSearch", data=post).decode("utf-8", "ignore")
    m = re.search(r'Search Results \(1 - (\d+) of (\d+)\)', results)
    total = int(m.group(2)) if m else 0
    item_ids = list(dict.fromkeys(re.findall(r'item_id="(\d+)"', results)))
    if not item_ids:
        raise RuntimeError("NC: pending venue search returned no item ids")
    cache = {}
    if os.path.exists(NC_DETAIL_CACHE):
        try: cache = json.load(open(NC_DETAIL_CACHE))
        except Exception: cache = {}
    out, excluded, fetched = [], {}, 0
    new_cache = {}
    for item_id in item_ids:
        hit = cache.get(item_id)
        if hit:
            fields, permits = hit["fields"], hit["permits"]
        else:
            time.sleep(0.3)  # polite sequential detail fetches
            try:
                page = _nc_fetch(opener, f"{NC_BASE}/Permit/Information/{item_id}", timeout=45).decode("utf-8", "ignore")
            except Exception as e:
                excluded[f"detail_fetch_error:{type(e).__name__}"] = excluded.get(f"detail_fetch_error:{type(e).__name__}", 0) + 1
                continue
            fields, permits = _nc_detail(page)
            fetched += 1
        new_cache[item_id] = {"fields": fields, "permits": permits}
        venue = [pp for pp in permits if pp["type"] in NC_NAME_TO_CODE and pp["status"] == "Pending-Temporary"]
        if fields.get("Current Status") != "Pending-Temporary" or not venue:
            excluded["not_pending_venue_on_detail"] = excluded.get("not_pending_venue_on_detail", 0) + 1
            continue
        def us(s):
            try: return datetime.strptime(clean(s), "%m/%d/%Y").date()
            except Exception: return None
        issued = [d for d in (us(pp["issued"]) for pp in venue) if d]
        expires = [d for d in (us(pp["extended"] or pp["expires"]) for pp in venue) if d]
        issued_d = min(issued) if issued else None
        if issued_d and (today_d - issued_d).days > max_age_days and (not expires or max(expires) < today_d):
            excluded["stale_temp_expired"] = excluded.get("stale_temp_expired", 0) + 1
            continue
        codes = sorted({NC_NAME_TO_CODE[pp["type"]] for pp in venue},
                       key=lambda x: NC_PRIORITY.index(x) if x in NC_PRIORITY else 99)
        addr = city = zipc = ""
        phys = fields.get("Physical Address", "")
        mm = re.match(r'(.+),\s*([^,]+),\s*[A-Z]{2}\s*(\d{5})', phys)
        if mm: addr, city, zipc = mm.group(1).strip(), mm.group(2).strip(), mm.group(3)
        elif phys: addr = phys
        if not city: city = fields.get("Town", "").strip()
        county = fields.get("County", "").strip()
        out.append(rec(item_id, fields.get("Corporation", ""), fields.get("Trade Name", ""),
                       addr, title(city), county, county or title(city), codes[0],
                       "Pending-Temporary", issued_d.isoformat() if issued_d else "",
                       fields.get("Phone", ""), zipc))
    os.makedirs(OUT, exist_ok=True)
    with open(NC_DETAIL_CACHE, "w") as f:
        json.dump(new_cache, f)
    # Dedupe identical dba+address (separate brewery/distillery apps at one site)
    seen_pairs, deduped = set(), []
    for r in out:
        k = ((r["dba"] or r["name"]).lower(), r["address"].lower())
        if k in seen_pairs and r["address"]:
            excluded["duplicate_dba_address"] = excluded.get("duplicate_dba_address", 0) + 1
            continue
        seen_pairs.add(k); deduped.append(r)
    deduped.sort(key=lambda x: x["date"], reverse=True)
    return deduped, {"searchTotalVenuePending": total, "uniqueItemIds": len(item_ids),
                     "detailPagesFetched": fetched, "detailCacheHits": len(item_ids) - fetched,
                     "excluded": excluded,
                     "cadence": "Permittee Search live; temp-issued dates same-day at probe"}

# ---------------- Arizona (DLLC issued search: interim pending + newly issued) ----------------
AZ_BASE = "https://dllc.azliquor.gov/azdlprod/pub/Default.aspx?PossePresentation=LicenseSearch"
AZ_TYPE_IDS = {
 "001":"17194163","002":"17194164","003":"17194165","004":"17194166","005":"17194167",
 "006":"17194168","007":"17194169","008":"17194170","009":"17194171","010":"17194172",
 "10S":"17194173","011":"17194174","012":"17194175","12G":"17194176","013":"17194177",
 "014":"17194178","015":"17194179","016":"17194180","017":"17194181","17W":"17194182",
 "018":"17194183","019":"17194184","020":"17194185","021":"17194186","02D":"17194187",
 "02L":"17194188","02M":"17194189","02W":"17194190","09S":"17194191","COO":"17194192",
 "CRA":"17194193","INP":"17194194","SEC":"17194195","REG":"17194196","BYO":"17194197",
}
AZ_COUNTIES = {"01":"Apache","02":"Cochise","03":"Coconino","04":"Gila","05":"Graham",
 "06":"Greenlee","07":"Maricopa","08":"Mohave","09":"Navajo","10":"Pima","11":"Pinal",
 "12":"Santa Cruz","13":"Yavapai","14":"Yuma","15":"La Paz"}
AZ_VENUE = {"001","003","006","007","009","010","011","012","013","014","018","019"}
AZ_EXCLUDE = {"002","02D","02L","02M","02W","004","005","008","015","016","017","17W",
              "020","021","BYO","COO","CRA","REG","SEC","10S","09S","12G"}

class _AzSession:
    """Posse guest search via curl (urllib truncates this host intermittently)."""
    def __init__(self):
        self.jar = tempfile.NamedTemporaryFile(delete=False, suffix=".cookies").name
    def _curl(self, args):
        last = None
        for attempt in range(3):
            p = subprocess.run(["curl", "-sS", "--max-time", "120", "-A", UA,
                                "-c", self.jar, "-b", self.jar, "-e", AZ_BASE] + args,
                               capture_output=True, text=True)
            if p.returncode == 0 and len(p.stdout) > 1000:
                return p.stdout
            last = p.stderr[:200]; time.sleep(3)
        raise RuntimeError(f"AZ curl failed: {last}")
    def search(self, date_from, date_to, type_code=None):
        d0, d1 = date.fromisoformat(date_from), date.fromisoformat(date_to)
        if (d1 - d0).days > 60:  # server rejects Effective ranges over 60 days
            rows, cur = [], d0
            while cur <= d1:
                end = min(cur + timedelta(days=60), d1)
                rows += self.search(cur.isoformat(), end.isoformat(), type_code)
                cur = end + timedelta(days=1); time.sleep(2)
            return rows
        page = self._curl([AZ_BASE])
        def hidden(name):
            m = re.search(rf'id={name}\b[^>]*value="([^"]*)"', page)
            return html.unescape(m.group(1)) if m else ""
        datachanges = hidden("datachanges")
        for col, val in [(1535042, date_from), (1535058, date_to)]:
            if val: datachanges += f",('C','S0',{col},'{val} 00:00:00')"
        datachanges += ",('F','',0,0)"
        changesxml = ""
        if type_code:
            changesxml = ('<object id="S0"><column name="LicenseType"><![CDATA['
                          + AZ_TYPE_IDS[type_code] + ']]></column></object>')
        fields = [("currentpaneid", hidden("currentpaneid") or "1535033"),
                  ("paneid", "1535035"), ("functiondef", "5"),
                  ("sortcolumns", hidden("sortcolumns") or "{}"),
                  ("datachanges", datachanges), ("comesfrom", "posse"),
                  ("changesxml", changesxml), ("changespending", ""), ("changesonobject", "")]
        args = []
        for k, v in fields: args += ["--data-urlencode", f"{k}={v}"]
        time.sleep(2)  # polite; POST takes ~15-60s server-side
        result = self._curl(args + [AZ_BASE])
        if "must not be greater than 60" in result:
            raise RuntimeError("AZ: server 60-day range error")
        return _az_parse_grid(result)

def _az_parse_grid(page):
    page = re.sub(r"<script.*?</script>", "", page, flags=re.S | re.I)
    pat = re.compile(r'<span id="([A-Za-z]+)_1535035_\d+_(\d+)_sp"[^>]*>(.*?)</span>', re.S)
    rows = {}
    for field, oid, val in pat.findall(page):
        val = re.sub(r"<br\s*/?>", "\n", val, flags=re.I)
        val = "\n".join(clean(html.unescape(re.sub(r"<[^>]+>", "", part))) for part in val.split("\n"))
        rows.setdefault(oid, {})[field] = val
    return list(rows.values())

def _az_date(s):
    try: return datetime.strptime(clean(s), "%b %d, %Y").date()
    except Exception: return None

def _az_county(row):
    num = row.get("LicenseNumber", "")
    series = (row.get("LicenseType", "").split() or [""])[0]
    rest = num
    for prefix in (series, series.lstrip("0"), series[:2]):
        if prefix and num.startswith(prefix):
            rest = num[len(prefix):]; break
    return AZ_COUNTIES.get(rest[:2], "") if rest[:2].isdigit() else ""

def _az_classify(row):
    series = (row.get("LicenseType", "").split() or [""])[0]
    eff, orig = _az_date(row.get("EffectiveDate")), _az_date(row.get("OriginalIssueDate"))
    if series == "INP":
        return "pending_interim" if row.get("State") == "Active" else "interim_not_active"
    if series in AZ_EXCLUDE or series not in AZ_VENUE:
        return "excluded_nonvenue_addon"
    if row.get("State") != "Active":
        return "venue_not_active"
    if eff and orig and -14 <= (eff - orig).days <= 0:
        return "new_venue_issued"
    return "venue_renewal_transfer_amendment"

def _az_rec(row, status):
    lines = [l.strip() for l in row.get("Premise", "").splitlines() if l.strip()]
    dba = lines[0] if lines else ""
    city = zipc = ""
    addr_lines = []
    for l in lines[1:]:
        m = re.match(r"^(.+?)\s*,\s*([A-Z]{2})\s+(\d{5})(?:-\d{4})?$", l)
        if m: city, zipc = title(m.group(1)), m.group(3)
        elif l != "USA": addr_lines.append(clean(l))
    eff = _az_date(row.get("EffectiveDate"))
    county = _az_county(row)
    return rec(row.get("LicenseNumber", ""), row.get("Licensee", ""),
               "" if dba == "Event Location" else (title(dba) if dba.isupper() else dba),
               title(", ".join(addr_lines)), city, county, county or city,
               row.get("LicenseType", ""), status,
               eff.isoformat() if eff else "", "", zipc)

def fetch_az(today, issued_days=90, inp_days=120):
    """AZ publishes no pending-application feed. Honest mixed feed:
    INP Interim Permit Active = pending subset (operating while transfer /
    same-series original pending, <=105 days) + venue licenses newly issued
    in the last 90 days (Original Issue Date within [Effective, Effective+14d]).
    Renewals/transfers/amendments/add-ons excluded. No phone published;
    county derived from license number."""
    today_d = date.fromisoformat(today)
    s = _AzSession()
    try:
        rows = s.search((today_d - timedelta(days=issued_days)).isoformat(), today)
        time.sleep(2)
        inp = s.search((today_d - timedelta(days=inp_days)).isoformat(), today, "INP")
    finally:
        try: os.remove(s.jar)
        except OSError: pass
    counts = {}
    for r in rows:
        counts[_az_classify(r)] = counts.get(_az_classify(r), 0) + 1
    out, seen = [], set()
    for r in rows:
        if _az_classify(r) == "new_venue_issued":
            k = (r.get("LicenseNumber"), r.get("EffectiveDate"))
            if k not in seen:
                seen.add(k); out.append(_az_rec(r, "Issued (new)"))
    inp_active = 0
    for r in inp:
        if _az_classify(r) == "pending_interim":
            inp_active += 1
            k = (r.get("LicenseNumber"), r.get("EffectiveDate"))
            if k not in seen:
                seen.add(k); out.append(_az_rec(r, "Pending (Interim Permit)"))
    out.sort(key=lambda x: (x["date"], x["id"]), reverse=True)
    return out, {"rawRows90d": len(rows), "classification": counts,
                 "inpRows120d": len(inp), "inpActive": inp_active,
                 "issuedWindowDays": issued_days, "inpWindowDays": inp_days,
                 "cadence": "DLLC guest search live database; no pending feed published"}



# ---------------- Illinois (Chicago: BACP pending if reachable + Socrata newly issued) ----------------
IL_CORE = {"1470", "1473", "1474", "1475"}
IL_BACP_TYPES = {
    "Consumption On Premises": "1475", "Tavern": "1470",
    "Package Goods": "1474", "Not-For-Profit Club": "1473",
}

def _il_bacp(today):
    """Chicago BACP liquor applications received in past six weeks.
    Akamai 403s datacenter egress (verified 2026-12-24); caller falls back
    to Socrata-only and records the block in meta. No bypass attempted."""
    b, _ = get("https://webapps1.chicago.gov/bacplicenseapplications/liquor", tries=1, timeout=45)
    text = b.decode("utf-8", "ignore")
    rows = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.S | re.I):
        cells = [clean(html.unescape(re.sub(r"<[^>]+>", " ", c)))
                 for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        if len(cells) < 5:
            continue
        legal, dba, addr, applied, paid = cells[:5]
        code = next((c for k, c in IL_BACP_TYPES.items() if applied.startswith(k)), "")
        if not code:
            continue  # patio/caterer add-ons and non-core classes
        addr = re.sub(r",?\s*Floor:.*$", "", addr).strip()
        rows.append(rec(f"bacp:{legal}|{addr}|{code}", title(legal), dba if not dba.isupper() else title(dba),
                        title(addr), "Chicago", "Cook", "Chicago", code,
                        "Pending application (Chicago BACP)", iso_date(paid), "", ""))
    if not rows:
        raise RuntimeError("IL BACP page returned no parseable pending rows")
    return rows

def fetch_il(today, issued_days=90):
    """Illinois has no statewide bulk feed (ILCC portal is login/reCAPTCHA;
    bulk is FOIA-only). Chicago is dual-licensed locally first, so the feed
    is Chicago: BACP pending applications (past 6 weeks, when reachable)
    + Socrata Business Licenses core liquor classes with
    application_type=ISSUE issued in the last 90 days (renewals excluded).
    Labeled mixed; state page discloses Chicago-only coverage."""
    today_d = date.fromisoformat(today)
    cutoff = (today_d - timedelta(days=issued_days)).isoformat()
    where = urllib.parse.quote(
        "license_code in (1470,1473,1474,1475) AND application_type='ISSUE' "
        f"AND date_issued>='{cutoff}'")
    b, _ = get(f"https://data.cityofchicago.org/resource/r5kz-chrr.json?$where={where}"
               "&$order=" + urllib.parse.quote("date_issued DESC,id") + "&$limit=50000")
    rows = json.loads(b)
    out, seen_addr = [], set()
    for r in rows:
        if clean(r.get("license_code")) not in IL_CORE:
            continue
        key = (clean(r.get("account_number")), clean(r.get("address")).upper())
        # one lead per account+premises; keep first (newest) core class
        if key in seen_addr:
            continue
        seen_addr.add(key)
        dba = clean(r.get("doing_business_as_name"))
        out.append(rec(r.get("license_id") or r.get("id"), title(r.get("legal_name")),
                       dba if not dba.isupper() else title(dba), title(r.get("address")),
                       "Chicago", "Cook", "Chicago", clean(r.get("license_code")),
                       "Recently issued", iso_date(r.get("date_issued")), "",
                       clean(r.get("zip_code"))[:5]))
    meta = {"issuedRawRows": len(rows), "issuedWindowDays": issued_days, "cutoff": cutoff,
            "cadence": "Chicago Socrata updated daily; BACP pending list rolling 6 weeks"}
    try:
        pending = _il_bacp(today)
        issued_keys = {(r["name"].lower(), r["address"].lower()) for r in out}
        pending = [r for r in pending if (r["name"].lower(), r["address"].lower()) not in issued_keys]
        out = pending + out
        meta["bacpPendingRows"] = len(pending)
    except Exception as e:
        meta["bacpPendingRows"] = 0
        meta["bacpBlocked"] = re.sub(r"https?://\S+", "[url]", str(e))[:160]
    out.sort(key=lambda x: x["date"], reverse=True)
    return out, meta

# ---------------- Michigan (MLCC weekly XLSX: conditional + snapshot-diff) ----------------
MI_VENUE = {"Class C", "Tavern", "B-Hotel", "A-Hotel", "Club", "Brew Pub",
            "Class G-1", "SDM", "SDD", "SDD Resort", "Watercraft",
            "Continuing Care Retirement Center"}
MI_PRIORITY = ["Class C", "Tavern", "B-Hotel", "A-Hotel", "Club", "Brew Pub",
               "Class G-1", "SDD", "SDD Resort", "SDM", "Watercraft",
               "Continuing Care Retirement Center"]
MI_SNAPSHOT = os.path.join(OUT, "mi-snapshot.json")

def fetch_mi(today, window_days=90):
    """MLCC publishes a weekly Excel roster with NO date fields, so newly
    issued cannot be isolated from one file. Mixed feed: (1) Conditional
    licenses = ownership transfers / new SDM awaiting final approval
    (pending subset, age unknown, <=1 year by rule); (2) Active venue
    businesses first appearing in the roster vs our prior snapshot within
    90 days (snapshot-diff; cold start = baseline, no backfill). Renewals
    never appear. Snapshot lives in private/ (gitignored); if it does not
    persist between runs (CI), the feed is Conditional-only, still honest."""
    today_d = date.fromisoformat(today)
    b, h = get("https://www.michigan.gov/lara/-/media/Project/Websites/lara/lcc/"
               "License-Lists/Master-License-List.xlsx", timeout=180)
    rows = list(xlsx_rows(b))
    hdr = None
    for n, d in rows[:5]:
        vals = {clean(v) for v in d.values()}
        if "LARA Business ID" in vals and "Status" in vals:
            hdr = {k: clean(v) for k, v in d.items()}
            break
    if not hdr:
        raise RuntimeError("MI MLCC XLSX: header row not found")
    title_date = ""
    for n, d in rows[:3]:
        m = re.search(r"Updated\s+(.+)", " ".join(d.values()))
        if m:
            title_date = iso_date(m.group(1).replace(" ", " ", 1)) or clean(m.group(1))
    by_biz = {}
    raw = 0
    for n, d in rows:
        r = {hdr.get(k, str(k)): clean(v) for k, v in d.items()}
        bid = clean(r.get("LARA Business ID")).lstrip("0")
        typ = clean(r.get("Type (Deprecated)")) or clean(r.get("Type"))
        typ = {"Specially Designated Merchant": "SDM",
               "Specially Designated Distributor": "SDD",
               "Specially Designated Distributor Resort": "SDD Resort"}.get(typ, typ)
        status = clean(r.get("Status"))
        if not bid or typ not in MI_VENUE or status not in ("Active", "Conditional"):
            continue
        if clean(r.get("County: County")).upper() == "OUTSTATE":
            continue
        raw += 1
        e = by_biz.setdefault(bid, {"row": r, "types": [], "statuses": set()})
        if typ not in e["types"]:
            e["types"].append(typ)
        e["statuses"].add(status)
        if status == "Conditional":
            e["row"] = r
    snap = {}
    if os.path.exists(MI_SNAPSHOT):
        try: snap = json.load(open(MI_SNAPSHOT))
        except Exception: snap = {}
    baseline = not snap
    cutoff = (today_d - timedelta(days=window_days)).isoformat()
    out, new_snap = [], {}
    for bid, e in by_biz.items():
        first = snap.get(bid) or (today if not baseline else "baseline")
        new_snap[bid] = first
        r = e["row"]
        types = sorted(e["types"], key=lambda t: MI_PRIORITY.index(t) if t in MI_PRIORITY else 99)
        addr_raw = clean(r.get("Address"))
        city = zipc = ""
        m = re.search(r",\s*([^,]+),\s*MI\s+(\d{5})", addr_raw)
        if m:
            city, zipc = title(m.group(1)), m.group(2)
        street = addr_raw.split(",")[0] if addr_raw else ""
        county = title(r.get("County: County"))
        phone = re.sub(r"\D", "", clean(r.get("Phone")))
        phone = f"({phone[:3]}) {phone[3:6]}-{phone[6:]}" if len(phone) == 10 else clean(r.get("Phone"))
        dba = clean(r.get("DBA"))
        base = rec(bid, title(r.get("Account Name")), dba if not dba.isupper() else title(dba),
                   title(street), city, county, county or city, types[0], "", "",
                   phone, zipc)
        if "Conditional" in e["statuses"]:
            base["status"] = "Pending — conditional license"
            out.append(base)
        elif first != "baseline" and first >= cutoff:
            base["status"] = "Recently issued (first seen in MLCC roster)"
            base["date"] = first
            out.append(base)
    os.makedirs(OUT, exist_ok=True)
    with open(MI_SNAPSHOT, "w") as f:
        json.dump(new_snap, f)
    out.sort(key=lambda x: (x["date"], x["id"]), reverse=True)
    return out, {"rawVenueRows": raw, "venueBusinesses": len(by_biz),
                 "conditionalBusinesses": sum(1 for e in by_biz.values() if "Conditional" in e["statuses"]),
                 "snapshotBaseline": baseline, "rosterUpdated": title_date,
                 "lastModified": h.get("Last-Modified", ""),
                 "cadence": "MLCC roster updated weekly; no issue dates published"}

# ---------------- Tennessee (TABC license search JSON, newly issued) ----------------
TN_VENUE = {
    ("Liquor by the Drink", "Restaurant"): "LBD Restaurant",
    ("Liquor by the Drink", "Limited Service"): "LBD Limited Service",
    ("Liquor by the Drink", "Wine Only"): "LBD Wine Only",
    ("Liquor by the Drink", "Hotel-Motel"): "LBD Hotel-Motel",
    ("Liquor by the Drink", "Club"): "LBD Club",
    ("Liquor by the Drink", "Caterer"): "LBD Caterer",
    ("Liquor by the Drink", "Special Legislation"): "LBD Special Legislation",
    ("Retail", "Retail Package Store"): "Retail Package Store",
    ("Retail", "Wine in Grocery Store"): "Retail Wine in Grocery Store",
}

def _tn_pull(opener, token, lic_type_id):
    """POST the search form (server echoes criteria into obj1..obj11 in the
    returned page), then call LoadTable with those AdditionalValues."""
    form = {"RLPS": "", "DBA": "", "License": str(lic_type_id), "LicenseSubType": "",
            "Business_Name": "", "strtNum": "", "Address": "", "City": "",
            "County": "", "State": "", "Status": "", "search": "search",
            "__RequestVerificationToken": token}
    req = urllib.request.Request(
        "https://rlpsmobile.abc.tn.gov/LicenseSearch/LicenseSearchIndex",
        data=urllib.parse.urlencode(form).encode(),
        headers={"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded",
                 "Referer": "https://rlpsmobile.abc.tn.gov/LicenseSearch/LicenseSearchIndex"})
    with opener.open(req, timeout=90) as r:
        page = r.read().decode("utf-8", "ignore")
    objs = re.findall(r"var obj\d+ = '([^']*)';", page)
    if len(objs) < 11:
        raise RuntimeError(f"TN: expected obj1..obj11 in search response, got {len(objs)}")
    token2_m = re.search(r'name="__RequestVerificationToken"[^>]*value="([^"]+)"', page)
    cols = [("licenseNumber", "co"), ("licenseType", "eq"), ("licenseSubType", "eq"),
            ("dba", "co"), ("businessName", "co"), ("address", "co"), ("county", "eq"),
            ("state", "eq"), ("city", "co"), ("exipirationDate", "gte"),
            ("licenseStatus", "eq")]
    payload = {
        "draw": 1, "start": 0, "length": -1,
        "columns": [{"data": c, "name": n, "searchable": True, "orderable": True,
                     "search": {"value": "", "regex": False}} for c, n in cols],
        "order": [], "search": {"value": "", "regex": False},
        "AdditionalValues": ["Additional Parameters 1", "Additional Parameters 2"] + objs[:11],
    }
    req = urllib.request.Request(
        "https://rlpsmobile.abc.tn.gov/LicenseSearch/LoadTable/",
        data=json.dumps(payload).encode(),
        headers={"User-Agent": UA, "Content-Type": "application/json",
                 "XSRF-TOKEN": token2_m.group(1) if token2_m else token,
                 "Referer": "https://rlpsmobile.abc.tn.gov/LicenseSearch/LicenseSearchIndex"})
    with opener.open(req, timeout=180) as r:
        data = json.loads(r.read())
    return data.get("data") or []

def fetch_tn(today, issued_days=90):
    """TABC public license search JSON (updated nightly). issueDate is
    preserved across renewals, so newly issued = issueDate in last 90 days.
    Transfers get a new license number + fresh issueDate and are not
    separable. Beer-only permits are local and not in this feed.
    No ZIP/phone published. ~5 duplicate join rows per license: dedupe by
    licenseNumber, first non-null dba is the true DBA."""
    today_d = date.fromisoformat(today)
    cutoff = (today_d - timedelta(days=issued_days)).isoformat()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    req = urllib.request.Request("https://rlpsmobile.abc.tn.gov/LicenseSearch/LicenseSearchIndex",
                                 headers={"User-Agent": UA})
    with opener.open(req, timeout=90) as r:
        page = r.read().decode("utf-8", "ignore")
    m = re.search(r'name="__RequestVerificationToken"[^>]*value="([^"]+)"', page)
    if not m:
        raise RuntimeError("TN: antiforgery token not found on search page")
    token = m.group(1)
    raw_total, by_num = 0, {}
    for lic_type in (1, 2):  # LBD, Retail
        rows = _tn_pull(opener, token, lic_type)
        raw_total += len(rows)
        for r in rows:
            num = clean(r.get("licenseNumber"))
            if not num:
                continue
            e = by_num.get(num)
            if e is None:
                by_num[num] = dict(r)
            elif not clean(e.get("dba")) and clean(r.get("dba")):
                e["dba"] = r.get("dba")
    out, seen_pair, excluded = [], set(), {}
    for num, r in by_num.items():
        ptype = TN_VENUE.get((clean(r.get("licenseType")), clean(r.get("licenseSubType"))))
        if not ptype:
            excluded["nonvenue"] = excluded.get("nonvenue", 0) + 1; continue
        if clean(r.get("licenseStatus")) not in ("Active", "About To Expire"):
            excluded["not_active"] = excluded.get("not_active", 0) + 1; continue
        issued = iso_date(r.get("issueDate"))
        if not issued or issued < cutoff or issued > today:
            excluded["outside_window"] = excluded.get("outside_window", 0) + 1; continue
        pair = (clean(r.get("businessName")).lower(), clean(r.get("address")).lower(), ptype)
        if pair in seen_pair:
            excluded["duplicate_business_address"] = excluded.get("duplicate_business_address", 0) + 1; continue
        seen_pair.add(pair)
        county = title(r.get("county"))
        addr = re.sub(r"^(\d+)\s+\1\s+", r"\1 ", clean(r.get("address")))
        dba = clean(r.get("dba"))
        out.append(rec(num, title(r.get("businessName")), dba if not dba.isupper() else title(dba),
                       title(addr), title(r.get("city")), county, county or title(r.get("city")),
                       ptype, "Recently issued", issued, "", ""))
    out.sort(key=lambda x: x["date"], reverse=True)
    return out, {"rawRows": raw_total, "uniqueLicenses": len(by_num),
                 "issuedWindowDays": issued_days, "cutoff": cutoff, "excluded": excluded,
                 "cadence": "TABC license search updated nightly"}

# ---------------- New Jersey (ABC monthly retail roster diff) ----------------
NJ_COUNTIES = ["Atlantic", "Bergen", "Burlington", "Camden", "Cape May", "Cumberland",
               "Essex", "Gloucester", "Hudson", "Hunterdon", "Mercer", "Middlesex",
               "Monmouth", "Morris", "Ocean", "Passaic", "Salem", "Somerset",
               "Sussex", "Union", "Warren"]
NJ_VENUE = {"31", "32", "33", "34", "35", "36", "37", "43", "44"}
NJ_PLACEHOLDER_DBA = {"ABC POCKET", "NONE", "NOT AVAILABLE", "N/A", ""}

def _nj_parse(data):
    rows = {}
    snap_date = ""
    for n, d in xlsx_rows(data):
        cells = [clean(d.get(k, "")) for k in sorted(d)]
        joined = " ".join(cells)
        if not snap_date:
            m = re.search(r"(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}", joined)
            if m:
                snap_date = iso_date(m.group(0))
        lic_idx = next((i for i, c in enumerate(cells)
                        if re.fullmatch(r"\d{4}-\d{2}-\d{3}-\d{3}", c)), None)
        if lic_idx is None:
            continue
        def at(off):
            j = lic_idx + off
            return cells[j] if 0 <= j < len(cells) else ""
        lic = cells[lic_idx]
        rows[lic[:11]] = {  # base = county-town-type-sequence
            "license": lic, "suffix": lic[12:], "type": lic[5:7],
            "establishment": at(2), "licensee": at(3), "inactive": at(4),
            "city": at(5), "address": at(6),
        }
    return rows, snap_date

def fetch_nj(today, window_days=90):
    """NJ ABC publishes a monthly retail roster XLSX with no issue dates.
    License suffix increments on transfer/amendment but not renewal, so
    diffing consecutive monthly rosters isolates new licenses (new base,
    ~1-3/mo, quota state) and new operators (suffix increment + licensee
    change, ~26-33/mo) plus rebrands. Archive backfill via WordPress media
    search gives ~90 days immediately. Pocket/inactive excluded.
    No phone published; county derived from license number."""
    today_d = date.fromisoformat(today)
    cutoff = (today_d - timedelta(days=window_days)).isoformat()
    b, _ = get("https://www.njoag.gov/wp-json/wp/v2/media?search=RETAIL-LICENSE-REPORT"
               "&per_page=50&_fields=date,source_url", tries=3, timeout=90)
    media = [m for m in json.loads(b) if m.get("source_url", "").endswith(".xlsx")]
    media.sort(key=lambda m: m["date"])
    # keep snapshots whose media date is within window + one prior baseline
    keep = [m for m in media if m["date"][:10] >= cutoff]
    prior = [m for m in media if m["date"][:10] < cutoff]
    if prior:
        keep = [prior[-1]] + keep
    if len(keep) < 2:
        raise RuntimeError("NJ: fewer than 2 monthly rosters available for diff")
    snaps = []
    for m in keep[-5:]:
        data, _ = get(m["source_url"], timeout=180)
        rows, snap_date = _nj_parse(data)
        if len(rows) < 5000:
            raise RuntimeError(f"NJ roster {m['source_url']} parsed only {len(rows)} rows")
        snaps.append((snap_date or m["date"][:10], rows, m["source_url"]))
    leads = {}
    diffs = []
    for (d0, prev, _), (d1, cur, _) in zip(snaps, snaps[1:]):
        if d1 < cutoff:
            continue
        n_new = n_transfer = n_rebrand = 0
        for base, r in cur.items():
            if r["type"] not in NJ_VENUE or r["inactive"]:
                continue
            if clean(r["establishment"]).upper() in NJ_PLACEHOLDER_DBA and not r["city"]:
                continue
            p = prev.get(base)
            if p is None:
                if r["suffix"] != "001":
                    continue  # reappearing old pocket license, not new
                status, n_new = "Recently issued (new license)", n_new + 1
            elif r["suffix"] != p["suffix"]:
                if clean(r["licensee"]).upper() != clean(p["licensee"]).upper():
                    status, n_transfer = "Recently issued — new operator", n_transfer + 1
                elif (clean(r["establishment"]).upper() != clean(p["establishment"]).upper()
                      or clean(r["address"]).upper() != clean(p["address"]).upper()):
                    status, n_rebrand = "Recently issued — rebrand/relocation", n_rebrand + 1
                else:
                    continue  # corporate-structure amendment only
            else:
                continue
            county = NJ_COUNTIES[int(base[:2]) - 1] if base[:2].isdigit() and 1 <= int(base[:2]) <= 21 else ""
            street = clean(r["address"])
            if r["city"]:
                street = re.sub(r"\s+" + re.escape(clean(r["city"])) + r",\s*NJ\s+\d{5}.*$",
                                "", street, flags=re.I)
            street = re.sub(r",\s*NJ\s+\d{5}.*$", "", street, flags=re.I)
            zipm = re.search(r"NJ\s+(\d{5})", r["address"])
            dba = clean(r["establishment"])
            if dba.upper() in NJ_PLACEHOLDER_DBA:
                dba = ""
            leads[base] = rec(r["license"], dba if not dba.isupper() else title(dba),
                              title(r["licensee"]), title(street), title(r["city"]),
                              county, county or title(r["city"]), r["type"], status, d1,
                              "", zipm.group(1) if zipm else "")
        diffs.append({"from": d0, "to": d1, "new": n_new, "newOperator": n_transfer,
                      "rebrand": n_rebrand})
    out = sorted(leads.values(), key=lambda x: (x["date"], x["id"]), reverse=True)
    return out, {"snapshots": [s[0] for s in snaps], "diffs": diffs,
                 "windowDays": window_days, "cutoff": cutoff,
                 "cadence": "NJ ABC retail roster published monthly; leads dated by roster month"}


FETCHERS = {"TX": fetch_tx, "NY": fetch_ny, "CA": fetch_ca, "VA": fetch_va, "PA": fetch_pa,
            "CT": fetch_ct, "IN": fetch_in, "WA": fetch_wa, "CO": fetch_co, "MO": fetch_mo,
            "FL": fetch_fl, "OH": fetch_oh, "NC": fetch_nc, "AZ": fetch_az,
            "IL": fetch_il, "MI": fetch_mi, "TN": fetch_tn, "NJ": fetch_nj}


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
