# AMS Excel export repair — feature branch

**Status:** Code changes committed on `feature/ams-cloud-relay`; full local backend/frontend tests and a real Microsoft Excel open/repair check are **pending**.

## Report behavior

- **Punch Details / Daily Summary:** One **Export Excel (.xlsx)** button. The export contents selector chooses **Daily Summary + Punch Details**, **Daily Summary Only**, or **Punch Details Only**. Every saved punch is preserved in the details sheet; correction/normalization notes remain visible. The details sheet shows the date separately from the complete punch timestamp.
- **All dates:** Export is now enabled. The backend resolves the earliest/latest punch matching the selected employee/department directly from SQLite. It applies the same maximum-day and maximum-row limits as other reports. If the full history exceeds those limits, the server responds with an explicit date-range error; select **Custom** dates and export in bounded parts. There is no silent history truncation.
- **Monthly Summary:** One Excel button; existing organized, raw, and combined sheets remain available.
- **Formatted Attendance Table:** One Excel button; sorting and current filters are retained.
- **CSV:** No CSV buttons remain in the attendance exports. The three report endpoints reject CSV/other non-XLSX formats with HTTP 400.

## Why a downloaded workbook could appear corrupt

The previous browser code revoked its object URL immediately after triggering download. Some browser/download workflows, including slower Firefox sessions, may still be consuming the blob at that instant. The previous code also trusted a binary response without checking its actual file signature, which meant JSON/HTML errors or a truncated response could be saved with an `.xlsx` label.

Now the browser:
1. Verifies nonempty ZIP-based XLSX bytes (`PK\x03\x04`) before saving.
2. Extracts a JSON error message instead of downloading it as Excel.
3. Revokes its temporary download URL after 30 seconds, not immediately.

The backend now:
1. Generates actual ExcelJS XLSX output only (no CSV branch).
2. Strips XML-invalid control characters that older biometric firmware may put into names/notes, and neutralizes formula-looking text.
3. Checks ZIP signature and content length and sends the correct spreadsheet MIME type, `Content-Length`, and `no-store` headers.
4. Is covered by an ExcelJS-generated workbook round-trip test that reopens a workbook containing Unicode, invalid control characters and unsafe-looking formula text.

The ZIP signature check prevents mislabeled error responses, but **does not alone prove an XLSX archive is structurally complete**; the server round-trip test and a real Excel open test are still required.

## Verification without reinstalling Node

Node 22 installer acceptance is deferred by user request. Development feedback with existing Node 24 can be run without `fnm`:

```powershell
cd E:\AMS-cloud-relay-test
git switch feature/ams-cloud-relay
git pull --ff-only

npm --prefix backend test
npm --prefix frontend run test:records
npm --prefix frontend run lint
npm --prefix frontend run build
```

Finally download one small real punch range and open it in Microsoft Excel and LibreOffice (if available), confirming no repair/corruption prompt, expected worksheet names, headers, filters and every requested punch. Also test **All dates** with a bounded history, and with a longer history to confirm a meaningful range error instead of downloading a fake workbook. Repeat on the same browser that previously showed the error.

**Not touched:** stored punches, K40 hardware, SQLite attendance history, cloud relay access or `master`. This is report generation and download UX only.
