#!/usr/bin/env python3
"""Fetch + normalize live liquor-license feeds for 12 states (stdlib only).

PRIVATE OUTPUT ONLY: writes full normalized rows (names, street addresses, phones)
to private/states/<ST>.json, which is git-ignored and never copied into dist/.
scripts/sync-states.mjs turns those rows into the redacted public summary.

Each state is fetched independently: a failure writes private/states/<ST>.error
and leaves any previous private/states/<ST>.json untouched, so one hiccup never
fails the whole daily build.

Usage: python3 scripts/fetch_states.py [--only TX,CA]
"""
import base64, csv, gzip, html, io, json, os, re, sys, time, urllib.request, urllib.error, uuid, zipfile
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


FETCHERS = {"TX": fetch_tx, "NY": fetch_ny, "CA": fetch_ca, "VA": fetch_va, "PA": fetch_pa,
            "CT": fetch_ct, "IN": fetch_in, "WA": fetch_wa, "CO": fetch_co, "MO": fetch_mo,
            "FL": fetch_fl, "OH": fetch_oh}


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
