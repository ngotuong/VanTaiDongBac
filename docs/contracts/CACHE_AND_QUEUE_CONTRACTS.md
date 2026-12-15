# CACHE_AND_QUEUE_CONTRACTS

## Invariant ghi/queue (trạng thái triển khai tại PROJECT_CONTEXT)

- Enqueue so canonical payload/action/module/actor; cùng key đổi intent → 409, kể cả insert race.
- Fund append dùng journal V2 sau migration: payload nằm trong sheet ẩn `SYS_FUND_WRITE_INTENTS`, marker Developer Metadata `FUND_WRITE_INTENT_V2` gắn vào row dimension để đi theo thao tác chèn/di chuyển dòng; chỉ complete sau verify/flush và hậu kiểm voucher. Trước migration, writer vẫn đọc/ghi tương thích note `VTDB_INTENT_V1` ở voucher cell. Migration chỉ chuyển journal có exact row, giữ nguyên note bị drift để đối soát; partial/drift/mất marker → `REQUIRES_RECONCILIATION`, không replay append.
- Migration 016 service-role RPC reap exhausted leases thành failed + log; min stale 900s; không claim active leases. Worker persistence error cô lập từng job.
- Mọi mutation Thu chi theo dõi job; terminal invalidate/refetch. Pending không coi là số tài chính chính thức.
- Push ledger theo endpoint/event hạn chế duplicate retry partial; vẫn at-least-once khi provider nhận/ledger lỗi hoặc concurrency.
- Maintenance: BUSINESS_WRITES_PAUSED (Vercel), WRITE_QUEUE_PAUSED (Script). Rollout/shared HEAD/copy-canary/rollback theo [R8 runbook](../operations/R8_REMEDIATION.md).
- Entry/Manage/Catalog giữ request ID của intent chưa xác nhận trong đời component; chỉ tạo ID mới cho cùng nội dung sau khi nhận jobId. Không cam kết giữ qua reload/đóng component; không lưu raw payload vào browser storage.
- Manual retry phải lấy persisted `payload.year`, kiểm năm active và PATCH theo `id + failed + updated_at` đã quan sát. Không có row đổi → báo conflict, không ghi log nhận retry giả; worker kiểm lại năm trước execute.


## 1. Mục đích và phạm vi

Tài liệu này định nghĩa contract hiện trạng của lớp Supabase cache, trạng thái đồng bộ và write queue trong hệ thống Vận tải Đông Bắc.

Phạm vi gồm:

- vai trò của từng bảng Supabase;
- primary key và quy ước cache key;
- payload ownership;
- cơ chế đọc, fallback và freshness;
- sync hẹp, trigger và full backfill;
- trạng thái/audit cache;
- write job schema và lifecycle;
- atomic claim, retry và stale recovery;
- idempotency cho Vận tải và Thu chi;
- side effect sau khi worker ghi Google Sheet;
- invariant bảo mật và vận hành.

Tài liệu không chuyển source of truth sang Supabase. Google Sheets vẫn là nguồn dữ liệu đối soát cuối cùng.

## 2. Nguyên tắc nền tảng

1. Supabase cache là bản sao phục vụ đọc nhanh, không phải dữ liệu nghiệp vụ chuẩn cuối cùng.
2. `write_jobs` lưu ý định ghi và trạng thái xử lý, không thay thế row đã ghi trong Google Sheet.
3. Frontend phải phân biệt `accepted` với `synced`.
4. Cache thiếu/lỗi phải fallback Apps Script khi luồng tương ứng hỗ trợ.
5. Payload cache có `ok:false` không được coi là cache hợp lệ.
6. Sau ghi, ưu tiên sync hẹp theo module/sheet/tháng.
7. Không chạy full backfill trong request người dùng.
8. Worker phải claim job atomically và có idempotency guard trước Google Sheet write.
9. Physical `deleteRow()` không được thực thi bất đồng bộ theo row index.
10. Không đưa service role key vào browser.
11. Không dùng cache Supabase để sửa ngược Google Sheet.
12. Migration đã chạy không được sửa; thay đổi schema phải dùng migration mới.
13. Mọi cache/queue có thể trùng logical key giữa các năm phải mang namespace năm hoặc exact Spreadsheet ID; không đọc row mới nhất không khóa năm.
14. Browser chỉ gửi năm. Vercel resolve exact workbook pair; năm lưu trữ chỉ đọc và write job phải chứa `payload.year` cùng server-resolved `payload.spreadsheetId`.

`payroll_explanation_bundles` (legacy v5) và `payroll_explanation_bundles_v6` (migration 017, RPC riêng) là cache dữ liệu nhạy cảm; không refresh/invalidate chéo phiên bản: browser không có quyền `select` trực tiếp. Chỉ service role đọc/ghi và API proxy-local đã xác thực mới trả đúng một nhân sự cho `admin`/`operator`. API chỉ công nhận payload đúng `contractVersion` và cùng `source_data_version` với `report_bundles`; nếu lệch, payload cũ bị ẩn và client chỉ được xếp hàng refresh đúng tháng.

## 3. Phân loại bảng Supabase

Candidate nguồn dầu local (chưa deploy): Transport planner5 giữ scope/cơ chế lease của planner4 và lập lại cursor cũ khi activate. `NL_Dau` thay đổi qua edit trực tiếp hoặc probe phải enqueue `catalogOptions` cho `''` (all) và `dau`; vẫn ưu tiên publication Dashboard/report, không rebuild DM/startup hoặc form khác nếu không có catalog edit. Lỗi options giữ đúng cursor/retry, không ACK scope chưa xong. API options tiếp tục đọc Supabase theo năm; Manage/Entry dùng `useEntryCatalogs` đọc khi mount và revalidate mỗi 30 giây lúc visible, không force đọc Sheet. Phản hồi năm cũ/unmount bị bỏ; lỗi nền giữ data đang có; không reset draft/filter/page/date. Khi mở Entry embedded, parent dừng polling catalog định kỳ để child đảm nhiệm. Các khoảng này là chu kỳ đọc, không phải cam kết end-to-end SLO; cache/queue/backend phải cập nhật trước.

### 3.1. Cache đọc

| Bảng | Module | Nội dung |
| --- | --- | --- |
| `report_bundles` | Vận tải | Dashboard và report bundle theo kỳ |
| `startup_bundles` | Chung/Vận tải | Dữ liệu màn hình khởi động |
| `catalog_bundles` | Vận tải/Thu chi | Catalog/form options/display sheet bundle |
| `manage_data_bundles` | Vận tải | Dữ liệu `NL_*` gần nhất hoặc theo tháng |
| `fund_overview_bundles` | Thu chi | Tổng quan Thu chi latest/theo tháng |
| `fund_transaction_bundles` | Thu chi | Giao dịch gần nhất/theo tháng |
| `fund_loan_bundles` | Thu chi | Khoản vay latest/theo tháng |
| `payroll_explanation_bundles` | Vận tải/Lương | Bằng chứng giải trình theo tháng và nhân sự; server-only |

### 3.2. Quan sát và queue

| Bảng | Vai trò |
| --- | --- |
| `sync_status` | Trạng thái lần sync gần nhất theo `sync_key` |
| `sync_generations` | Generation/outbox metadata server-only cho foreground lane tương lai; không phải cache hoặc ACK nghiệp vụ |
| `write_jobs` | Write intent, lifecycle, result và retry metadata |
| `write_job_logs` | Nhật ký chuyển trạng thái/thực thi của job |

### 3.3. Auth/RBAC liên quan

| Bảng | Vai trò |
| --- | --- |
| `app_users` | Allowlist user, role và trạng thái active |

`app_users` không phải cache nghiệp vụ nhưng được RLS function dùng để cấp quyền đọc các bảng cache/queue.

## 4. Contract chung của cache bundle

### 4.0. Namespace nhiều năm

- `report_bundles`: tách bằng `spreadsheet_id`.
- `startup_bundles`: `form_type=<year>:<legacy_form_type>`.
- `catalog_bundles` Vận tải: `catalog_key=transport:<year>:<legacy_catalog_key>`; key Quỹ tiếp tục chứa năm.
- `manage_data_bundles`: `sheet_name=<year>:<legacy_sheet_name>`.
- `fund_*_bundles`: tách bằng cột `year`.
- `sync_status`: status gắn dữ liệu năm dùng prefix `<year>:`; health hạ tầng dùng key global.
- Script Properties của signal/queue/lease/cursor/data-version mang suffix `_<year>`.

Migration `019` sao chép row legacy Vận tải sang namespace 2026 và giữ row cũ cho rollback. Runtime mới không fallback sang row legacy khi đọc năm đã chọn.

### 4.1. Payload

Các bảng cache lưu `payload jsonb`. Payload là response/domain object đã được Apps Script tạo từ Google Sheets.

Contract:

- Apps Script service sở hữu cấu trúc payload;
- frontend là consumer, không tự ghi payload;
- payload phải JSON-serializable;
- date phải được serialize ổn định;
- không chứa secret/service role key/proxy secret;
- không chứa object Apps Script không serialize được;
- `ok:false` không được upsert như một bundle thành công;
- thay đổi shape phải kiểm tra toàn bộ consumer và fallback.

### 4.2. Timestamp

Các bundle có:

- `synced_at`: thời điểm source được đồng bộ;
- `created_at`;
- `updated_at` do trigger database cập nhật.

Frontend dùng `synced_at` để hiển thị độ mới. Không dùng `created_at` làm thời điểm dữ liệu gần nhất sau upsert.

### 4.3. Upsert

Apps Script upsert theo primary key của từng bảng bằng service role.

Upsert phải:

- ghi đầy đủ primary key;
- thay payload như một bundle nguyên tử;
- cập nhật `synced_at`;
- không tạo nhiều row cho cùng logical key;
- ghi `sync_status` phù hợp khi sync step thành công hoặc lỗi.

### 4.4. Read contract

Frontend đọc bằng Supabase REST:

- filter exact theo key;
- order `synced_at desc`;
- limit 1;
- dùng JWT user khi Auth bật;
- dùng anon key chỉ làm API key/public project identifier.

Bundle hợp lệ khi:

- HTTP thành công;
- có row;
- có `payload`;
- payload không chứa `ok:false`;
- key trả về đúng request.

Nếu không hợp lệ, frontend fallback Apps Script thay vì render lỗi cache như dữ liệu.

### 4.5. Daily business summary cho Web Push

Nếu một dòng đúng ngày có Số chuyến/Khối lượng/Doanh thu không phải số hữu hạn, producer công bố `ok:true, available:false` cùng `qualityReason`, `offendingRow`, `date`, `syncedAt`, không công bố tổng tiền/số chuyến một phần. Đây là lỗi chất lượng dữ liệu của nhánh tổng hợp; pipeline vẫn tiếp tục dispatch các nhánh độc lập. Consumer phải giữ `available:false`, không ép trường thiếu thành 0. Admin thấy cảnh báo chất lượng có ID ổn định theo ngày; cảnh báo tự hết khi bundle hợp lệ. Dispatcher bỏ qua digest không khả dụng và không ghi ledger digest thành `sent`/`no-subscriptions`, để lần hợp lệ sau còn được gửi trong cửa sổ lịch 12 giờ hiện hành. Lỗi đọc nguồn/header hoặc ghi cache vẫn là lỗi kỹ thuật phải retry, không được đổi thành thành công. Contract này không mở rộng lịch gửi, không bảo đảm exactly-once khi hai worker gửi đồng thời và không sửa queue/journal nghiệp vụ.

`manage_data_bundles` giữ một bundle nội bộ phục vụ bản tổng hợp 12:00 trưa ngày hôm sau:

```text
sheet_name = <year>:XL_VanChuyen
filter_key = daily-summary:latest
```

Payload tổng hợp các dòng của ngày Việt Nam liền trước từ nguồn công thức `XL_VanChuyen`: `trips`, `volume`, `revenue`, `vehicleCount`, `projectCount`, `sourceRows`, `date`, `syncedAt`, chi phí dầu/lương cùng availability, số dòng lương khớp/không khớp và nhóm lý do không khả dụng không chứa PII. Các cột nghiệp vụ được resolve theo exact header; riêng doanh thu chấp nhận `Doanh thu` hoặc alias lịch sử `Doanh thu ước tính`, tuyệt đối không dùng index cố định vì cột `Ưu đãi nội bộ` có thể nằm trước `Đơn giá`/`Doanh thu`. Thiếu header bắt buộc phải fail-closed. Service chỉ đọc workbook qua `SpreadsheetApp.openById`; không ghi hoặc sửa công thức/sheet. Bundle này là dữ liệu nội bộ của dispatcher, không được trả qua API trung tâm thông báo cho browser.

Khi dựng push, Vercel đọc thêm đúng `fund_overview_bundles(year, month_key)` chứa ngày liền trước và chỉ cộng các `details` có `date` trùng ngày đó. `Chi Quỹ` loại nhiên liệu cùng các nhóm đã được hạch toán riêng theo spreadsheet contract để không trừ hai lần; tổng chi gốc vẫn có thể giữ cho đối soát. Nếu bundle Quỹ hoặc một nguồn chi bắt buộc chưa tồn tại, nội dung phải ghi rõ chưa có dữ liệu thay vì hiển thị 0 giả. Mỗi chỉ số trong body Web Push nằm trên một dòng riêng; delivery key theo ngày vẫn chống phát lặp.

Bundle `notifications:active` giữ cảnh báo chênh lệch hiện hành và tối đa 48 giờ cho sự kiện `reconciliation-resolved`. Sự kiện thành công chỉ được tạo khi cùng khóa nguồn `ngày + biển số + dự án + sourceRow` chuyển từ một cảnh báo chênh lệch ở bundle trước sang trạng thái `Khớp`; không tạo cho mọi dòng vốn đã khớp và không phát lại ở mỗi tick.

### 4.6. Cảnh báo số dư Quỹ và badge

Trạng thái triển khai thuộc `PROJECT_CONTEXT.md`. Cảnh báo Quỹ có ID ổn định theo rule, không thay theo số dư hoặc `synced_at`. Dispatcher chung loại Quỹ khỏi nhánh sự kiện mới và gọi cùng `FundLowBalanceAlertService` với endpoint lịch riêng. Quy tắc bật/tắt, ngưỡng, nhóm nhận và preference vẫn do cấu hình hiện hành quyết định; cooldown tính riêng từng endpoint thiết bị theo số phút đã lưu. Quỹ an toàn rồi xuống thấp lại trong thời gian chờ không bỏ qua cooldown.

State server-only dùng bảng `notification_rule_states` hiện có với key `fund-current-balance-below-10m:device:<endpoint SHA-256 prefix>`; không thêm schema. Lượt gửi khởi tạo row bằng insert-ignore rồi giữ chỗ bằng conditional PATCH theo `last_sent_at` đã đọc. Giữ chỗ ghi mốc thời gian trước khi gọi push; hoàn tất chỉ khi còn đúng token. Lỗi HTTP xác định trả lại mốc cũ để thiết bị đó được retry; thiết bị đã gửi thành công không bị gửi lại. Timeout không xác định hoặc crash sau khi push được nhận giữ thời gian chờ để tránh spam; có thể trì hoãn một lượt không xác định đến hết cooldown. State tổng của rule chỉ là tổng hợp/nguồn kế thừa khi thiết bị chưa có state riêng. Dry-run đọc eligibility từng thiết bị, không gửi hoặc giữ chỗ.

Push sự kiện kèm `badgeIds`; worker chỉ tăng badge cho ID chưa thấy và tuần tự hóa cập nhật đồng thời. Lời nhắc Quỹ kèm `preserveBadge`, không đổi số chưa đọc. Worker chỉ cache count và tối đa 2.000 ID, không cache dữ liệu nghiệp vụ. Khi app mở, panel thay thế badge state bằng count thực và đúng tập ID hiện hành (kể cả đã đọc), rồi worker phản hồi `APP_BADGE_SET`; client retry một lần nếu chưa nhận ACK. Retry cùng ID không biến cảnh báo đã đọc thành chưa đọc. Badge cũ đã cộng sai cần mở app một lần để được tính lại; ID của cảnh báo đã hết được loại khỏi badge ledger để lần tái phát sau đó có thể tăng badge đúng một lần. Trạng thái đọc vẫn theo tài khoản trên từng thiết bị.

App badge dùng cùng số chưa đọc cục bộ với chuông. Client gửi số tuyệt đối và ID hiện hành bằng message `SET_APP_BADGE`; service worker lưu `{count, seenIds}` trong cache riêng `vtdb-badge-state-v1` và ACK kết quả. Push nghiệp vụ mới gửi `unreadDelta`; daily digest gửi `preserveBadge=true` vì không tạo một item chưa đọc trong trung tâm. Service worker không có fetch handler và không cache request hay payload nghiệp vụ.

## 5. `report_bundles`

### 5.1. Schema contract

Primary key:

```text
(spreadsheet_id, report_month)
```

Columns:

- `spreadsheet_id text`;
- `report_month text`;
- `source_sheet_names text[]`;
- `payload jsonb`;
- `cache_version text`, nullable cho row legacy;
- `source_data_version text`, nullable cho row legacy;
- `details_hash text`, nullable hoặc SHA-256 chữ thường 64 ký tự;
- `generation_id text`, `published_at timestamptz`, `publication_id bigint`, nullable/empty cho row legacy;
- `synced_at`, `created_at`, `updated_at`.

Ba cột metadata cutover được thêm bằng migration `010`; ba cột publication được thêm bằng migration `024`. Chúng không thay primary key và không biến Supabase thành source of truth.

### 5.2. Key convention

`report_month` có các dạng:

- label kỳ báo cáo thực tế, ví dụ `05/2026`, `06/2026`, `07/2026`;
- `Tất cả`;
- `__dashboard_latest__` cho dashboard/latest trips;
- giá trị được `resolveBundleMonth_()` chuẩn hóa từ request như `latest`.

Không dùng `YYYY-MM` thay thế label report nếu service/report controller đang dùng `MM/YYYY`. Cache key phải khớp giá trị backend thực sự resolve.

### 5.3. Source

Payload có thể đọc từ:

- `BC_TongQuan`;
- `BC_BangLuong`;
- `BC_TongHopXe`;
- `NL_VanChuyen` cho dashboard/latest trips;
- sheet tạm từ `BC_TongQuan` để tính trực tiếp chi tiết tháng khi Supabase miss/lỗi; `SYS_ReportCache` đã nghỉ khỏi runtime.

`source_sheet_names` phải phản ánh các sheet nguồn chính của bundle.

### 5.4. Sync

Transport refresh dùng `SUPABASE_PENDING_TRANSPORT_REPORT_SYNC` và lease property riêng dưới ScriptLock; debounce 15 giây. Trigger ghi tín hiệu bền theo UID/workbook do owner đăng ký; không native metadata/ScriptLock. Worker drain vào queue, không xóa signal; tín hiệu mới vẫn pending nếu đến trong khi drain. Signal giữ tập `eventTypes` và tối đa 50 scope `gridId/startRow/numRows` tới durable ACK. Runtime live/gates thuộc context. Write payload và source fingerprint có thể chỉ định tháng hẹp; report label là `MM/YYYY`, queue month là `YYYY-MM`.

- Lease queue/realtime bền vững **7 phút**, claim atomic và kiểm token ownership; parity guard cũng kiểm lease. Không dựa CacheService có thể bị evict.
- Transport planner4/Fund planner3 (runtime live theo context), tối đa30stage nhẹ; lượt chính45s, hai module chia sẻ60s giữa stage và mỗi lượt Transport dừng sau1report. Probe publish recent/tháng hiện hành hoặc tháng poll chỉ định trước khi quét catalog/helper. Với scoped human edit, quiet window15s được neo vào `signal.at`/thời điểm edit cuối (explicit operational delay vẫn neo vào lúc enqueue), nên drain trễ không tự cộng thêm một cửa sổ chờ. Generation ưu tiên dựng Dashboard + report tháng trên cùng `source_data_version`, kiểm version trước/sau khi dựng và upsert cả hai row `report_bundles` trong một batch Supabase trước manage cache/probe/lịch sử; phần còn lại chuyển background nhưng vẫn giữ trong lease. Publication pair không bị chặn bởi payroll explanation: API giải trình fail-closed theo `source_data_version`, ẩn payload cũ và client tự enqueue refresh riêng. Luồng report thường/manual vẫn đồng bộ payroll v6 trước report và retry nếu nguồn đổi hoặc payroll lỗi. Sau probe, danh mục thay đổi đứng trước discovery/cache tháng cũ; tất cả tháng ưu tiên còn lại được publish trước background, chỉ ghi danh sách tháng đã publish sau sync thành công. Cache tháng cũ vẫn discover và refresh đầy đủ. Catchable failure retry cùng cursor sau30s, hard timeout reclaim sau expiry; một Google/UrlFetch call chưa có deadline cưỡng bức.
- Sự kiện mới ở pending riêng; owner cũ không xóa hoặc ghi đè nó. Sau mỗi stage/checkpoint an toàn, worker drain lại signal đúng module rồi chỉ được rotate lease do chính nó sở hữu; token owner đổi/foreign owner phải fail closed và yield. Foreground Transport đã checkpoint sẽ giữ yên cursor cũ trong quiet window15s, rồi gộp/replan generation mới nhất trong cùng invocation khi đủ hạn; history và Fund capture vẫn có cùng cơ chế priority replan. Replan giữ đủ sheets/catalogs/tháng cũ, xóa task plan lỗi thời và đổi lease token. Capture bị đổi stamp vốn phải restart; lần restart ưu tiên publish lists mới. Không preempt active hoặc hard-crash lease. Sau3replan phải publish1cache nền/lịch sử trước lần ưu tiên tiếp. ACK queue chỉ xác nhận scope đã enqueue/hoàn tất bền; Dashboard/report thành công mới ghi `publicationAcks` gồm `generationAt`, `generationId`, `cacheKey`, `publishedAt` và status `transport_publication_dashboard|report`. Khi cùng một cửa sổ có scoped `EDIT` và structural `onChange`, edit exact sheet/tháng đi foreground với `full=false`; full verified scope đi `SUPABASE_PENDING_TRANSPORT_BACKGROUND_SYNC_<year>` và chỉ chạy sau khi cả hai foreground queue hết pending. Structural signal không có edit scope vẫn full verified ở foreground. Verification/safety không biến mọi tháng lịch sử thành scope ưu tiên.
- Manage discovery hợp tháng nguồn với mọi `month:*` đã cache, chỉ đọc key và phân trang. Đổi ngày/xóa dòng cuối vẫn publish tháng cũ rỗng; cache-index lỗi phải retry discovery trước ACK. Payload `ok:false` không publish.
- Catalog table/options/startup, manage, dashboard và report là stage riêng; log chỉ tên/thời gian, không payload/PII. Candidate Fund publish lists latest/tháng ưu tiên trước capture200rows/page, rồi overview latest/tháng ưu tiên, lịch sử/options/catalog. Discovery giữ tháng nguồn và scope lease cũ, lỗi phải retry trước ACK; không gọi full-year Fund batch trong realtime tick. Plan403 được lập lại theo scope khi candidate activate, không giữ cursor task cũ với planner mới.
- Housekeeping đến hạn được ưu tiên mỗi4lượt khi không có priority generation sắp đến hạn. Sau drain signal, scheduler snapshot hai foreground queue và chỉ đưa queue priority vào vòng claim; priority còn trong quiet window ≤60giây phải yield nhanh, không bắt đầu native housekeeping nguyên khối. Priority lease còn xa hơn guard có thể nhường lượt cho housekeeping để tránh starvation. Candidate tiếp tục worker nếu còn budget chung; safety mỗi giờ enqueue toàn scope bền. Transport probe values/display/formulas chỉ refresh input đổi; mixed signal/poll vẫn probe, hash chỉ commit sau cache dưới lease ownership. Fund scratch CacheService không phải queue; mất chunk/hash hoặc stamp đổi phải restart, không ACK thiếu dữ liệu. Forced reads bypass TTL; UTF-8 chunks dưới100KB. Regression foreground-first: `tests/r8-tick-deferral.test.js`.
- Sync/audit nguồn Vận tải bắt buộc bypass read cache60s; catalog table/options và startup sync đọc mới, không dùng catalog cache6h. Tham số force chỉ đổi đường đọc nội bộ, không bump report version cho từng manage stage; public read mặc định giữ TTL. Không commit input hash mới dựa trên payload đọc cũ. Publisher startup/catalog từ chối payload null/ok=false trước upsert/status; lỗi nguồn phải retry, không ACK/cache success. Regression: `tests/r8-forced-source-read.test.js`.
- Source fingerprint toàn vùng đến hạn 5 phút, report-output fingerprint đến hạn 1 phút. Transformation version thay đổi phải làm invalidation nguồn tương ứng.
- Refresh nội bộ dùng token guard; `INSERT_GRID`/`REMOVE_GRID` do temp report skip để tránh vòng lặp; row-level structural changes vẫn queue.

Frontend revalidate mỗi 30 giây. Poll interval là thời điểm đến hạn, không phải SLA: full scope, quota/contention và native Google call có thể làm cache chậm. `synced_at`, stage cursor và report–v6 exact version là bằng chứng freshness; status OK cũ không chứng minh hàng đợi hiện tại đã ACK. Deployment và gate thực tế thuộc [context](../../PROJECT_CONTEXT.md).

**D4 atomic publication/invalidation (migration024; rollout thuộc context):** foreground worker chỉ publish khi producer outbox `SYNC_GENERATION_SHADOW_ENABLED`, cờ `SYNC_FOREGROUND_PUBLISH_ENABLED` và allowlist `SYNC_FOREGROUND_PUBLISH_SPREADSHEET_IDS` cùng cho phép exact workbook. RPC service-role `publish_sync_generation_pair` kiểm lease/generation/version rồi atomically upsert Dashboard + tháng, ACK generation và tạo một metadata invalidation `preview`; retry mơ hồ trả lại publication đã commit, không tạo event/bundle thứ hai. Browser không đọc `report_bundles`, `sync_generations` hoặc invalidation table trực tiếp. Route SSE same-origin đã xác thực chỉ trả ID/tháng/generation/version/timestamp, client xóa/bỏ qua cache trình duyệt và gọi loader same-origin; revalidation 30 giây còn là safety net.

**D5 Production audience (migration025; rollout thuộc context):** RPC chỉ nhận `preview|production`; Apps Script lấy audience từ `SYNC_FOREGROUND_PUBLICATION_AUDIENCE`, Vercel reader lấy từ `PUBLICATION_INVALIDATION_AUDIENCE`, và hai script deploy pin giá trị tương ứng. Publication Production còn yêu cầu exact workbook allowlist và `SYNC_FOREGROUND_PUBLISH_EXPIRES_AT` chưa hết hạn. Hai event key thuộc cùng generation (producer signal và queue acceptance) ACK về một publication đã tồn tại, không ghi lại bundle. `activateSyncGenerationProductionCanary` mở cửa sổ 30 phút; `rollbackSyncGenerationForeground` tắt ba flag, xóa allowlist/expiry và đưa audience về Preview.

**Publication ordering (migration028 candidate; live state thuộc context):** mọi writer `report_bundles`, kể cả live-compute và legacy queue, phải gọi server-only `begin_report_publication(workbook, source_data_version)` trước khi đọc payload. DB cấp UUID gắn exact workbook/version và sequence `read_order`; không dùng timestamp client, generation UUID hoặc thứ tự chuỗi version làm đồng hồ. Token chỉ nằm trong persistence boundary. Một token dùng được cho cặp/batch; retry cùng key chỉ nhận lại nội dung giống hệt. Reservation lỗi thì publisher worker dừng trước build; public live-compute vẫn được trả dữ liệu nguồn nhưng bỏ cache publication, không tạo ACK giả.

DB serialize publication ngắn theo workbook; trigger áp dụng cho cả direct upsert và RPC. Không chấp nhận read order thấp hơn row hiện hành; với hai version nguồn dạng số epoch, cũng chặn version giảm dù reservation mới hơn. Row cũ order=0 giữ numeric watermark khi khởi tạo contract. Pair kiểm cả Dashboard và tháng trước write, nên một key mới hơn làm cả cặp cũ bị từ chối. RPC chuyển generation còn lease hợp lệ sang terminal `superseded`, không tạo invalidation hoặc publication ACK; retry mơ hồ đọc terminal này thay vì replay. Duplicate cùng generation vẫn ACK publication đầu tiên và không ghi lại cache. API/Supabase reader không đổi payload nghiệp vụ.

Identity `generation_id/publication_id/published_at` chỉ giữ khi khớp exact invalidation có cùng read token/version/cache key. Legacy upsert mang token mới thay payload sẽ xóa identity atomic cũ; không giả lập invalidation mới, revalidation nền hiện hành vẫn áp dụng. Ledger reservation chỉ giữ workbook/version/UUID/order/time, server-only và chưa có automatic retention/delete. Trước cleanup sau này phải bảo toàn token được bundle/invalidation tham chiếu và mọi read đang chạy; không clear ledger để rollback.

Migration028 chặn writer cũ thiếu reservation trước lần ghi mới; vì thế apply migration và shared HEAD/Preview cần cửa sổ ghép cặp được duyệt. Rollback sau migration không thể trả riêng runtime455/456: phải giữ adapter reservation + xử lý `superseded` tương thích hoặc forward-fix; không drop guard/schema hoặc phục payload cũ thủ công. Regression SQL transaction thật và RLS: `scripts/test-report-publication-sql.mjs`; runtime: `tests/report-publication-ordering.test.js`.

**Publication maintenance (migration029 candidate; chưa mặc định live):** `report_publication_control` khởi tạo `paused=true`, epoch1; chỉ owner được gọi `set_report_publication_paused(paused,expected_epoch,reason)`. Service chỉ SELECT control, browser không có quyền; không tự hết hạn hoặc tự mở lại. Reservation và mọi INSERT/UPDATE `report_bundles` giữ SHARE lock trên control tới hết transaction. Owner pause cần FOR UPDATE nên chỉ commit sau khi các transaction publication đã được nhận hoàn tất; token trước pause/resume bị đổi epoch và không thể ghi lại. Đây là drain transaction publication, không chứng minh mọi execution/build Google Sheets đã kết thúc. Các build cũ được fence tại lần ghi; cùng generation vẫn có thể reserve/build lại, không terminal `superseded` chỉ vì bảo trì.

Maintenance/epoch mismatch trả HTTP423 `REPORT_PUBLICATION_PAUSED|EPOCH_CHANGED`. Transport gắn `publicationDeferred/refreshDeferred`, không replay hoặc đặt cooldown transport; legacy worker giữ scope/cursor, foreground lưu retryable `publication_maintenance` và nhả đúng lease. Duplicate ACK của publication đã commit vẫn được đọc, không ghi payload/invalidation mới.029 thu hồi13 quyền service dư trên đúng3 bảng, gồm MAINTAIN; giữ report SELECT/INSERT/UPDATE, queue/ledger SELECT+RPC và ACL Quỹ. Không đổi default ACL toàn schema.

Gate integration có thể chạy `npm run test:publication:http -- --record-dir=artifacts/<record>`: PostgreSQL17/PostgREST14.15 được pin digest, network Docker internal và không publish port, JWT/dữ liệu tổng hợp. `--fallback-dir=<source-directory>` kiểm gói fallback riêng nếu đã chuẩn bị. Test chạy runtime GS trong VM với HTTP thật; Google Sheet boundary tổng hợp, không thay hosted Apps Script/immutable-version QA hoặc SLO.028+029 phải apply atomic cùng history và bootstrap đóng trong window được duyệt; release cần owner COMMIT/resume rồi xác minh bằng session mới. Không dùng wrapper028 đơn lẻ cũ cho batch mới.

**D5B generation admission/quarantine (migration026 live từ D5C):** WebApp `submitRows` persist generation ngay sau exact Sheet commit bằng `write_jobs.id`, `sheetName/gridId/startRow/inserted`, rồi chỉ request dispatch sau legacy sync. Admission chỉ chấp nhận module `transport`, non-structural, tối đa 8 exact row range/100 dòng và nguồn `webapp:submitRows:<supported NL sheet>`, `sheet-trigger:EDIT` hoặc `sheet:<supported NL sheet>:EDIT`; Fund, full/structural, catalog, poll, safety, verification và downstream/internal source trả `recorded=false` trước RPC. `activateSyncGenerationProductionCanary` fail-closed trước khi ghi flag nếu không có đúng một trigger `reconcileSyncGenerationShadow`. Migration 026 thêm terminal status/metadata `quarantined` và RPC service-role nhận danh sách `event_key` exact; RPC chỉ nhận row `pending`, chưa dispatch, `attempts=0`, không lease, lưu batch/reason/timestamp và không delete/retry. Trạng thái rollout, quarantine và cleanup thuộc context.

**Contract R8 paging/deferral (trạng thái triển khai thuộc context):**Fund planner3 thêm `fundTransactionsScan/Publish`, đọc200rows/page một lần cho các filter tháng trong lease, cache manifest bất biến/chunk hash; durable queue chỉ giữ pointer nhỏ. Missing/corrupt chunks, headers/lastRow hoặc signal/data-version stamp đổi → restart trước publish; totalRows/months/rowIndex/date/money/debt/offset/limit giữ contract. Plan cũ được lập lại theo version3, giữ full/month scope; API edit không phát signal vẫn phụ thuộc polling/safety, không coi capture là snapshot giao dịch của Sheets.

**Fund1 candidate planner4 (local/QA; chưa Production):** source capture worker dùng gói tối đa1.000dòng để giảm Sheet RPC, caller khác giữ mặc định200; cache/API page vẫn200 và UI50. Tối đa30stage trong cùng budget/runway/yield guard hiện có, không ép chạy native call qua deadline. Publish transaction latest/tháng ưu tiên trước phần đọc khoản vay. Overview được tái sử dụng toàn bộ transaction source pages chỉ khi manifest đã complete, hash từng block đúng và signal/data-version stamp giữ nguyên trước/sau materialize; không tái sử dụng danh sách `recent_500` đã cắt. Mất/corrupt cache hoặc đổi stamp trả `null` và giữ đường capture Overview phân trang an toàn. Khoản vay được đọc phân trang một lần trong capture Overview, rồi dùng cùng complete loan history để dựng mọi filter bằng chính reconciliation/period/current settlement rules của `FundLoanService`; không forced full Sheet read cho từng tháng trong worker. Số dư đầu kỳ/công nợ/Không qua Quỹ vẫn dùng đủ lịch sử cần thiết. Planner upgrade giữ full/month scope và lease ownership; không thay writer, queue admission, schema, publication epoch hoặc UI contract. Các API đọc trực tiếp ngoài staged worker vẫn giữ force-refresh behavior. Kết quả local không phải bằng chứng đạt latency Google/UI; trạng thái nghiệm thu và rollout thuộc `PROJECT_CONTEXT.md`.

**Fund3 candidate (local/QA, mặc định tắt):** `FUND_CAPTURE_REUSE_ENABLED=true` chọn planner6; vẫn đủ scope của planner5. Chỉ worker giữ memo trong một invocation: chuỗi ngày theo timezone/epoch/pattern và snapshot đã kiểm hash/stamp (tối đa2.097.152 UTF-16 chars), clone mới gồm Date cho từng consumer; không giữ financial data trong cursor/Properties hoặc qua invocation. Mỗi guard lấy metadata mới, kiểm stamp trước/sau; cache mất/corrupt ở invocation mới phải recapture. Latest và old/new/current priority vẫn là stage đơn; lịch sử Overview/Loans gộp tối đa3tháng cùng năm, request tối đa1.048.576 UTF-16 chars, vượt trần trở về stage đơn. Kiểm nguồn lần cuối trước HTTP; đổi nguồn giữ owned cursor, retry ngay để recapture; HTTP thất bại/ambiguous không tiến cursor, replay chỉ cache. Transaction page→manifest→prune giữ nguyên. Batch row-array không là atomic publication xuyên bảng/toàn Fund. Tắt flag phải drain/rebuild coherent cohort theo Fund2; planner6→5/4 không bỏ scope. Targets QA/benchmark không thay SLO edit→UI và không tự cho phép Production rollout.

**Fund2 candidate, feature flag mặc định tắt:** `FUND_REFRESH_EVENTS_ENABLED=true` bật metadata outbox `FUND_REFRESH_EVENT_V1_<year>_<uuid>` sau verified source commit, không chứa tiền/nội dung/credential. Sheet producer giữ old date hint và tọa độ, không đọc Sheet trong producer; direct/job producer dùng cùng staged worker. Mỗi event bất biến, consumer merge tối đa100 event, giữ event đến sau; ACK exact raw identity sau cả Fund và downstream queue admission bền. Crash/retry chỉ enqueue/publish cache, không replay source mutation. Revision riêng theo năm cùng pending-event digest tham gia capture stamp, nên ACK không đưa source identity về giá trị rỗng cũ. Metadata persistence lỗi phải được báo; Sheet legacy signal được giữ best effort, polling/safety vẫn là fallback. Source commit và metadata không cùng transaction: hard crash trong khoảng giữa vẫn là residual, không tuyên bố exactly-once outbox cho Sheets.

Planner5 làm mới toàn bộ12tháng của năm active, kể cả tháng đã rỗng sau move/clear, vì opening/closing phụ thuộc lịch sử và current balance/current loan settlement phụ thuộc toàn nguồn. Tháng old/new/current được ưu tiên; raw data event không kéo theo scan catalog, catalog/unknown/structural vẫn giữ scope đầy đủ. Giữ source1000/cache200/UI50, lease/cursor/hash/stamp/budget và cache-loss restart. Worker thêm `fundSourceVersion` vào overview/loan/transaction manifests/pages. Reader ghép range, manifest/pages và SSR financial surfaces từ chối503 nếu cohort khác nhau hoặc trộn legacy/versioned; toàn legacy vẫn tương thích, single-surface và force-live API chưa bảo đảm atomic cross-surface. Không migration hoặc atomic Fund publication ở checkpoint này. Khi rollback phải drain/rebuild coherent cohort; không chỉ tắt flag giữa publication rồi coi reader đã tương thích. Authenticated QA UI/notification, bound post-commit bridge/N2 và20real-edit latency là gate riêng; native staged worker PASS không thay thế các gate này.

Candidate HTTP upsert dùng `return=minimal`; chỉ retry GET/upsert/PATCH an toàn, tối đa3lần và không bắt đầu retry khi call trước đã mất45s. Insert/claim RPC không replay khi response chưa rõ. Log method/target/attempt/status/duration/UTF-8 bytes, không URL filter/payload/credential. Quota tạo shared cooldown5–30phút+jitter, transport/throttling60–300s; lock serialize cooldown update/recovery. Property/lock outage có thể khiến cooldown chỉ giữ trong invocation; deferred là lỗi có giữ scope, không ACK hay success. Pause-property read lỗi fail closed, optional Fund flag đọc lazy.

Candidate queue dùng tryLock1s; transient Google lỗi được defer, không force-clear owner. Save cursor+yields một lần khi còn task, giữ lease active đến verification/ACK cuối; status một lần mỗi bounded worker turn. Housekeeping notification/source-poll lưu cursor sau bước thành công, tôn trọng budget giữa bước; partial được tiếp tục mỗi tick. Không advance fingerprint trước enqueue hoặc báo complete interval trước toàn chu kỳ; `ok:false` notification step phải retry. Dispatch giữ at-least-once. Native call/report-output poll/loan read chưa có hard deadline; không nới stale threshold hoặc tắt email.

**Status batching (runtime live/gate thuộc context):**Trong `syncRealtimeCache`, các trạng thái cache/worker được gom theo `sync_key` và upsert một lần ở cuối lượt, giữ nguyên row/message/`synced_at`; cùng key giữ bản ghi cuối như upsert tuần tự. `realtime_cache_worker` vẫn gửi ngay trước stage để không trì hoãn watchdog heartbeat. Lệnh sync trực tiếp ngoài tick vẫn ghi ngay. Flush xảy ra cả khi nghiệp vụ throw; lỗi telemetry không che lỗi nghiệp vụ, không replay/rollback ACK và không giữ buffer sang lượt sau. Queue/journal/notification delivery/RBAC không đổi. Buffer chỉ trong invocation:hard timeout có thể mất telemetry chưa flush; cache timestamps/queue vẫn là bằng chứng, không ACK theo telemetry. Trạng thái triển khai do context sở hữu; giảm request không bảo đảm latency của một native RPC. Regression:`tests/r8-status-batching.test.js`.

**Generation timeline (migration021/live):**`sync_timeline_events` giữ lịch sử metadata server-only theo `event_key`, không thay `sync_status`, queue hoặc publication ACK. Runtime ghi semantic build stamp cùng các event `signal`, `queued`, `claimed`, `stage_started`, `published`, `failed`; một publication pair phải có hai event `published` theo hai cache key. Event được batch một lần cuối tick để không thêm nhiều RPC vào critical path; hard timeout vẫn có thể làm mất batch chưa flush, nên bundle timestamp và queue/lease tiếp tục là bằng chứng chính. Không ghi payload, Sheet value, user ID hoặc credential. Regression:`tests/supabase-repositories.test.js`, `tests/r8-sync-priority.test.js`; trạng thái rollout runtime thuộc `PROJECT_CONTEXT.md`.

**Generation outbox shadow (migration022; rollout thuộc context):** installable trigger giữ legacy Script Property signal trước, rồi có thể dual-write metadata cùng generation vào `sync_generations`; khi legacy queue nhận scope, một row phase queue riêng cùng generation được ghi để so sánh grid/row/month/source version. WebApp programmatic write phải persist exact generation riêng, không trông chờ `onEdit`. Cờ `SYNC_GENERATION_SHADOW_ENABLED` mặc định false. Shadow không claim/publish Dashboard hoặc report, không đọc `e.value`, không lưu business payload/Sheet value/user/credential và lỗi RPC không được làm mất signal hoặc queue hiện hành. RPC enqueue idempotent fail-closed khi cùng key khác immutable scope; RPC claim dùng lease token/owner/expiry và `FOR UPDATE SKIP LOCKED`, reclaim lease hết hạn. Browser không có table/RPC privilege; service role không được direct insert/update/delete table. Regression:`tests/sync-generation-shadow.test.js`, `tests/transport-job-handler.test.js`, `tests/r8-sync-reliability.test.js`, `scripts/test-r8-sql.mjs`.

**P2 producer → dispatch (030–031; trạng thái triển khai thuộc context):** khi generation shadow và ít nhất một cờ foreground bật, producer Transport ghi primary signal trước, tăng report source version bằng UserLock ngắn rồi gọi đúng một RPC `enqueue_sync_generation_for_dispatch`. RPC030 commit row và `dispatch_requested=true` cùng transaction; producer không đọc Sheet, claim/build, sleep hoặc giữ ScriptLock. Lock metadata không lấy được thì giữ primary signal và để đường legacy/safety phục hồi; không ACK giả. Mọi lần tăng report version dùng cùng UserLock, giá trị mới lớn hơn cả clock và phiên bản trước; worker vẫn kiểm version trước/sau build và giữ reservation/epoch của028029.

RPC030 và request dispatch legacy/webapp sau031 chỉ coalesce row chưa có lease trong cùng year/module/queue/source/sheet/grid/row/month scope. Hai RPC dùng cùng advisory transaction lock theo scope; không lấy target row lock trước scope lock. Không sweep scope khác, không đổi owned lease/build stamp và không quét backlog lịch sử chưa dispatch.030 giữ terminal/owned row khi duplicate; RPC legacy giữ contract terminal exception và không phục hồi quarantined.031 là correction riêng, không sửa030 đã apply. Server role chỉ gọi RPC; browser không có quyền. Metadata dispatch không phải ACK publication hoặc ACK giao dịch, không chứng minh exactly-once Web Push. Reconciler theo phút vẫn nhận việc độc lập; P2 chưa thay nó bằng direct foreground hop của kiến trúc đích và không chứng nhận SLO30ngày. Regression: `tests/producer-dispatch-intent.test.js`, `scripts/test-producer-dispatch-sql.mjs` và full SQL gate.

### 5.5. Audit

Report audit:

1. đọc cache row;
2. tạo live bundle từ Google Sheet;
3. loại field volatile như `updatedAt`;
4. stable stringify/hash;
5. so sánh cached/live hash;
6. trả trạng thái missing/stale/ok/error.

Audit không tự sửa cache. Sync lại là thao tác riêng.

### 5.6. Feature flag cutover

Apps Script đã khóa vĩnh viễn report cache ở chế độ `supabase`. Script Property `REPORT_CACHE_MODE` chỉ còn là metadata tương thích; giá trị trống, `sheet`, `dual` hoặc không hợp lệ đều được chuẩn hóa thành `supabase`.

Runtime ưu tiên `payload.overview.details` ở Supabase. Nếu Supabase read lỗi/miss, Apps Script tính trực tiếp bằng bản sao tạm của `BC_TongQuan`, trả kết quả và upsert full bundle; không đọc, ghi hoặc tự tạo `SYS_ReportCache`. Rollback về cache Sheet đã nghỉ và không còn là đường phục hồi hợp lệ.

`syncAllReportBundles()` phải:

1. invalidation đúng một lần và lấy một `source_data_version`;
2. dựng bundle `Tất cả` trước để batch-compute toàn bộ tháng thiếu;
3. giữ map chi tiết trong memory theo `(spreadsheet_id, dataVersion)` trong cùng execution;
4. dựng/upsert từng tháng và `Tất cả` với cùng version;
5. không gọi force refresh làm tăng version riêng cho từng tháng.

## 6. `startup_bundles`

### 6.1. Schema contract

Primary key:

```text
form_type
```

Columns:

- `form_type text`;
- `payload jsonb`;
- timestamps.

### 6.2. Key convention

`form_type` là form startup, mặc định phổ biến:

```text
vanChuyen
```

Không dùng empty string và `all` lẫn nhau nếu service chưa normalize thành cùng key.

### 6.3. Source và sync

Payload đến từ `SheetService.getStartupData(formType)`.

Sync khi:

- chạy startup/catalog sync;
- tick luân phiên;
- full backfill;
- danh mục ảnh hưởng startup thay đổi.

## 7. `catalog_bundles`

### 7.1. Schema contract

Primary key:

```text
catalog_key
```

Columns:

- `catalog_key text`;
- `payload jsonb`;
- timestamps.

### 7.2. Key families

`catalog_key` có nhiều namespace logic:

- catalogs theo form Vận tải;
- catalog data theo `displaySheetName`;
- fund form options theo `year`;
- fund catalog theo `year` và `group`.

Key phải được tạo bằng helper tương ứng trong `SupabaseService`/`client_api`, không nối chuỗi riêng ở consumer.

Hai phía phải khớp:

- backend: `buildCatalogsKey_`, `buildCatalogDataKey_`, `buildFundFormOptionsKey_`, `buildFundCatalogKey_`;
- frontend: các helper `build*KeyForSupabase` tương ứng.

### 7.3. Virtual sheet

Catalog data cho `DM_ThamSo_TS` dùng display key riêng dù nguồn vật lý là `DM_ThamSo`.
`DM_GiaDau` là catalog vật lý và dùng key riêng theo chính tên sheet này.

Khi `DM_ThamSo` thay đổi, phải sync:

- catalog nguồn/form liên quan;
- `DM_ThamSo_TS` bundle;

Không tạo hoặc đồng bộ bundle `DM_ThamSo_GD`; display key này đã nghỉ.

### 7.4. Fund catalog

Fund form/catalog bundles dùng `year` trong key. Không cache danh mục file 2027 dưới key 2026 dù nội dung giống nhau.

## 8. `manage_data_bundles`

### 8.1. Schema contract

Primary key:

```text
(sheet_name, filter_key)
```

Columns:

- `sheet_name text`;
- `filter_key text`;
- `payload jsonb`;
- timestamps.

### 8.2. Sheet scope

Các sheet Vận hành:

- `NL_VanChuyen`;
- `NL_TaiXe`;
- `NL_Dau`;
- `NL_ChamCong`;
- `NL_Phat`;
- `NL_NghiVanHanh`;
- `NL_PhanCongLai`;
- `NL_SoDuLuong`.

Không tạo manage cache cho `DM_*`, `XL_*` hoặc `BC_*` bằng bảng này.

### 8.3. Filter key

Hai dạng chính:

```text
recent_500
month:YYYY-MM
```

`recent_500` là phạm vi cache tối đa, không đảm bảo payload luôn có đúng 500 row nếu Sheet ít dữ liệu hơn.

`month:YYYY-MM` chứa dữ liệu thuộc một tháng chuẩn hóa.

### 8.4. Read behavior

- Không có date filter: frontend ưu tiên `recent_500`.
- Khoảng ngày phủ tháng rõ ràng: frontend có thể đọc nhiều `month:*`, combine rồi filter lại.
- Cache tháng thiếu/lỗi: fallback Apps Script.
- Search/pagination thường được áp phía frontend trên payload đã đọc.

### 8.5. Sync behavior

Sau write `NL_*`:

- luôn cân nhắc `recent_500`;
- sync month từ row payload nếu xác định được;
- nếu thiếu context, fallback các tháng gần nhất;
- `NL_VanChuyen` còn ảnh hưởng dashboard/report.

Trigger chỉ enqueue; worker refresh recent/month theo discovery nguồn + cached keys tại mục 5.4.

Probe nguồn giữ hash của toàn vùng gồm values/display/formulas. Candidate local dùng cùng arrays để xác định tháng theo display header và raw date, tránh mở/quét Sheet lần hai khi kiểm tra cache đầy đủ. Chỉ giữ danh sách tháng cho probe vừa hoàn tất trong cùng lượt; mỗi probe mới đọc lại nguồn, không persist snapshot hoặc dùng cho writer. Discovery background vẫn đọc nguồn và cached month keys để xử lý tháng bị xóa/move. Trạng thái triển khai thuộc context.

`transport_probe_phase` chỉ ghi sheet/bước/start–end/ms/ok cho open, metadata, values/display/formulas, hash/months, property và cache index. Không ghi cell/formula/hash/exception/HTTP payload. Log lỗi không chặn nghiệp vụ; hard timeout có thể chỉ còn start cuối. Số RPC giảm trong test local không chứng minh độ trễ Production; vẫn cần native timing và edit thật.

### 8.6. Audit

Manage audit so sánh cache `recent_500` với live Sheet sau chuẩn hóa.

Modes:

- quick: số row nhỏ hơn, thường 50;
- deep: tới 500;
- một sheet hoặc toàn bộ `NL_*`.

Audit 50 row không phát hiện sai lệch ở row 51 trở đi. Deep audit mới bao phủ phạm vi `recent_500`.

## 9. Fund cache tables

### 9.1. `fund_overview_bundles`

Primary key:

```text
(year, month_key)
```

Key:

- `year`: ví dụ `2026`;
- `month_key=''`: latest/all context;
- `month_key='YYYY-MM'`: tháng cụ thể.

Payload: kết quả `FundService.getFundOverview()`.

#### Độ phủ lịch tháng của Quỹ

Full refresh phải xuất bản đủ 12 tháng thuộc đúng năm workbook, kể cả tháng không phát sinh, cùng bundle latest. Bundle tháng rỗng vẫn do builder từ snapshot nguồn đã xác minh tạo ra; số dư đầu/cuối kỳ và dư nợ có thể khác 0 do chuyển kỳ. Không dùng sự vắng mặt của cache làm chứng cứ số liệu bằng 0 hoặc bỏ qua khoảng trống giữa năm để trả tổng thiếu.

Planner calendar dùng phiên bản riêng để cursor cũ dựng lại kế hoạch và giữ phạm vi công việc. Danh sách tháng từ nguồn dùng cho thông tin nghiệp vụ, không thay thế coverage lịch. Runtime live/candidate và kết quả triển khai thuộc `PROJECT_CONTEXT.md`.

### 9.2. `fund_transaction_bundles`

Primary key:

```text
(year, filter_key)
```

Filter key:

```text
recent_500
month:YYYY-MM
month:YYYY-MM:recent_N
month:YYYY-MM:version:<cacheVersion>:page:<pageNumber>
```

Payload:

- `recent_500`: bundle gần nhất tương thích;
- `month:YYYY-MM`: manifest canonical của snapshot tháng, chứa `pagination.version/cachePageSize/pageCount/totalRows` và tối đa page đầu để tương thích đường đọc cũ;
- `month:YYYY-MM:version:...:page:...`: page bất biến tối đa 200 giao dịch;
- `month:YYYY-MM:recent_N`: kết quả bounded của sync nhanh sau write; không được ghi đè manifest canonical đầy đủ.

Worker capture đọc Sheet 200 dòng/lượt, xác minh header/lastRow/stamp rồi dựng snapshot tháng đầy đủ. Publisher ghi tất cả page của version mới trước, ghi manifest canonical sau cùng, rồi mới xóa page của version cũ. Vì vậy lỗi giữa chừng không làm browser thấy snapshot nửa vời; cleanup retry là idempotent. Không cần migration bảng vì primary key hiện hành đã cho phép namespace `filter_key` này.

Reader phải xác minh đủ `pageCount`. Một tháng không search có thể đọc trực tiếp page cần thiết; search/công nợ/khoảng nhiều tháng đọc đủ page của các manifest liên quan, lọc/dedupe/sort trước khi cắt trang. Lẫn bundle legacy và versioned trong cùng range phải fail closed.

### 9.3. `fund_loan_bundles`

Primary key:

```text
(year, month_key)
```

Key giống fund overview:

- empty month cho latest;
- `YYYY-MM` cho kỳ.

Payload: kết quả `FundService.getFundLoanOverview()`.

### 9.4. Sync sau write Thu chi

Full fund sync có thể gồm:

- overview latest;
- overview từng tháng;
- transactions recent;
- transactions từng tháng;
- loans latest;
- loans từng tháng;
- fund catalog/form options.

Sync hẹp sau write phải lấy month key từ:

- transaction date;
- loan date;
- payment date;
- filter/context liên quan.

Nếu không xác định được month key, service có thể fallback các tháng fund gần nhất.

### 9.5. Pending fund jobs

Pending giao dịch Thu chi:

- có thể được hiển thị trong form/nhật ký;
- không được merge vào KPI overview;
- không được coi là transaction chính thức;
- chỉ reload cache/live data sau job `synced`.

## 10. `sync_status`

### 10.1. Schema contract

Primary key:

```text
sync_key
```

Columns:

- `sync_key text`;
- `module text`;
- `status text`;
- `message text`;
- `synced_at timestamptz`;
- `updated_at timestamptz`.

### 10.2. Ý nghĩa

Mỗi row phản ánh trạng thái gần nhất của một sync scope, ví dụ:

- report month;
- manage sheet/month;
- fund bundle;
- transport sheet change;
- startup/catalog.

`sync_status` không phải event log đầy đủ. Upsert cùng `sync_key` thay trạng thái trước đó.

`sync_timeline_events` mới là lịch sử generation metadata; consumer không được dùng nó làm source of truth hoặc ACK nghiệp vụ.

### 10.3. Status

Code hiện ghi các trạng thái text theo sync operation. Consumer không nên suy diễn job lifecycle từ `sync_status`; write lifecycle nằm trong `write_jobs`.

Các trạng thái lỗi hàng đợi `refresh_queue_deferred:transport` và `refresh_queue_deferred:fund` phải được ghi đè về `ok` ngay khi một yêu cầu cùng scope được xếp hàng thành công. Notification Center cũng được phép coi lỗi hàng đợi đã hồi phục khi có trạng thái `ok` mới hơn tương ứng từ `transport_reports_manual_sheet` hoặc `fund_manual_sheet`. Nhờ đó lỗi contention tạm thời không tồn tại như một cảnh báo đang hoạt động.

### 10.4. Freshness

Độ tuổi được tính từ `synced_at`/`updated_at`. Một row cũ không tự chứng minh cache sai, nhưng là tín hiệu cần audit hoặc đọc live.

## 11. `write_jobs` schema contract

### 11.1. Identity và routing

| Column | Ý nghĩa |
| --- | --- |
| `id text` | Job ID/primary key |
| `module text` | `transport`, `fund`, ... |
| `action text` | Action worker phải thực thi |
| `payload jsonb` | Write intent bất biến về logic |
| `idempotency_key text` | Khóa chống enqueue trùng theo module |

Unique partial index:

```text
(module, idempotency_key)
WHERE idempotency_key IS NOT NULL AND idempotency_key <> ''
```

### 11.2. Lifecycle

| Column | Ý nghĩa |
| --- | --- |
| `status` | `pending`, `processing`, `synced`, `failed` |
| `attempts` | Số lần đã claim/thử xử lý |
| `max_attempts` | Giới hạn retry |
| `last_error` | Lỗi gần nhất |
| `next_run_at` | Thời điểm sớm nhất được claim |
| `locked_at` | Timestamp lock legacy/compatibility |
| `claimed_at` | Timestamp atomic claim hiện tại |
| `worker_id` | Worker đã claim |
| `synced_at` | Thời điểm job hoàn tất đồng bộ |

### 11.3. Result và timestamps

| Column | Ý nghĩa |
| --- | --- |
| `result jsonb` | Kết quả ghi Sheet/sync trả cho client |
| `created_at` | Thời điểm enqueue |
| `updated_at` | Thời điểm update gần nhất |

`result` chỉ đáng tin khi `status='synced'`. Job failed có thể có partial technical context nhưng không được coi là business success.

### 11.4. Status constraint

Chỉ chấp nhận:

```text
pending
processing
synced
failed
```

Không thêm status mới trong code trước khi có migration cập nhật constraint và frontend handling.

## 12. `write_job_logs` contract

Columns:

- `id bigserial`;
- `job_id` foreign key đến `write_jobs`;
- `status`;
- `message`;
- `details jsonb`;
- `created_at`.

Contract:

- log append-only theo sự kiện job;
- xóa job cascade xóa log;
- details không chứa secret;
- log dùng để chẩn đoán, không thay thế `write_jobs.status`;
- UI hiện không cần đọc toàn bộ log cho mọi job.

## 13. Action được phép queue

### 13.1. Feature flags

Các flag liên quan:

- `ASYNC_WRITE_ENABLED`: flag đại trà/legacy, hiện giữ false;
- `ASYNC_TRANSPORT_WRITE_ENABLED`: queue Vận tải;
- `ASYNC_FUND_TRANSACTION_ADD_ENABLED`: pilot thêm giao dịch Thu chi.

Không suy ra một flag bật nghĩa mọi action module đã queue.

### 13.2. Transport allowlist

Action hiện có:

- `transport/submitRows`;
- `transport/saveSheetRow`;
- `transport/deleteSheetRow` chỉ khi clear cột.

Sheet scope: `NL_*` được service công nhận.

### 13.3. Fund allowlist

Action hiện có:

- `fund/addFundTransactions`.

Không queue mặc định:

- update/delete transaction;
- add loan/payment;
- fund catalog writes.

### 13.4. Physical delete prohibition

Payload `transport/deleteSheetRow` phải có `columnsToClear` không rỗng.

Worker phải từ chối job yêu cầu physical `deleteRow()` vì:

- row index có thể dịch chuyển;
- retry có thể xóa dòng kế tiếp;
- idempotency theo row index không an toàn.

## 14. Enqueue contract

### 14.1. Validation trước enqueue

Trước khi tạo job:

- module/action phải nằm trong allowlist;
- feature flag phải bật;
- payload phải có scope hợp lệ;
- sheet phải thuộc module;
- `clientRequestId`/idempotency key phải hợp lệ;
- dữ liệu tối thiểu phải được validate đủ để không tạo job vô nghĩa.

### 14.2. Idempotency key

Nếu có idempotency key:

1. service tìm job cùng `(module,idempotency_key)`;
2. nếu đã có, trả job đó thay vì tạo mới;
3. nếu chưa có, insert job với ID ổn định/duy nhất;
4. unique index bảo vệ race condition.

Không dùng timestamp đơn thuần làm idempotency key nếu double-click có thể tạo hai timestamp khác nhau.

Web proxy namespace khóa bằng `action:clientRequestId`; cùng một intent UI phải giữ nguyên `clientRequestId` qua retry, và chỉ tạo khóa mới khi người dùng mở một intent mới hoặc lần trước đã được enqueue thành công.

### 14.3. Enqueue response

Response logic:

```json
{
  "ok": true,
  "accepted": true,
  "queued": true,
  "jobId": "...",
  "status": "pending"
}
```

Ý nghĩa:

- `accepted`: write intent đã được lưu;
- `queued`: Google Sheet chưa chắc đã đổi;
- `jobId`: khóa poll/retry;
- `status`: trạng thái hiện tại.

Frontend không được báo “đã lưu vào Google Sheet” chỉ từ response này.

## 15. Atomic claim contract

### 15.1. RPC

Worker gọi:

```text
public.claim_write_jobs(p_limit, p_worker_id, p_stale_seconds)
```

RPC:

- chạy `security definer`;
- chỉ service role được execute;
- chọn job `pending` đến hạn;
- có thể reclaim `processing` đã stale;
- yêu cầu `attempts < max_attempts`;
- dùng `FOR UPDATE SKIP LOCKED`;
- giới hạn batch 1–20;
- update status/attempt/worker/timestamp trong cùng transaction;
- trả các row đã claim.

### 15.2. Stale processing

Job `processing` được xem là stale dựa trên:

```text
coalesce(claimed_at, locked_at, updated_at)
```

và timeout tối thiểu 60 giây. Runtime hiện dùng 900 giây để dài hơn full report refresh đã quan sát. Update terminal chỉ hợp lệ khi row vẫn `processing` và `worker_id` còn thuộc worker hiện tại.

Reclaim không có nghĩa write trước chưa xảy ra. Worker vẫn phải chạy idempotency check ở Google Sheet.

### 15.3. Worker concurrency

`SKIP LOCKED` cho phép nhiều worker claim các job khác nhau. Không được thay RPC bằng flow:

1. SELECT pending;
2. sau đó PATCH processing;

vì flow đó có race condition.

## 16. Worker execution contract

### 16.1. Quy trình chung

1. Kiểm tra queue enabled.
2. Tạo worker ID.
3. Atomic claim batch.
4. Normalize job row.
5. Dispatch theo `module/action`.
6. Thực hiện idempotency/concurrency check.
7. Ghi Google Sheet.
8. Kiểm tra write result.
9. Sync cache/report liên quan.
10. Update job `synced` với result.
11. Append log.
12. Nếu lỗi, lập lịch retry hoặc đánh `failed`.

### 16.2. Success boundary

Job chỉ được đánh `synced` sau khi:

- write Sheet được xác nhận hoặc idempotent replay xác nhận write đã tồn tại;
- các bước bắt buộc sau write hoàn tất theo implementation.

Nếu sync cache không được coi là fatal ở một path cụ thể, result phải ghi rõ trạng thái sync; không được che giấu lỗi làm người vận hành hiểu nhầm cache đã mới.

### 16.3. Error boundary

Khi lỗi:

- giữ `last_error` ngắn gọn, không chứa secret;
- append `write_job_logs`;
- nếu còn attempt, đặt lại `pending` và `next_run_at`;
- nếu hết attempt, `failed`;
- không xóa job để che lỗi;
- không tự tạo job mới với payload khác.

## 17. Idempotency Vận tải

### 17.1. Append

Candidate hiện hành truyền job ID xuống write context và dùng `SheetWriteJournal`: Developer Metadata `WRITE_JOB_INTENT_V2` gắn vào đúng range cùng intent hash, cộng Script Property `WRITE_JOB_JOURNAL_<jobId>` cho trạng thái chuẩn bị. Marker theo range khi Sheet chèn hoặc di chuyển dòng; hash bao gồm sheet, shape, writable columns và giá trị dự kiến nhưng không khóa row number.

Replay chỉ có ba kết quả: writable cells khớp hoàn toàn thì trả `idempotentReplay=true` mà không gọi writer; tất cả còn trống thì tiếp tục crash-before-write; partial/drift/hash/shape/marker không nhất quán thì trả `REQUIRES_RECONCILIATION`. Reservation legacy `WRITE_JOB_RESERVATION_<jobId>` chỉ được chấp nhận khi row hiện tại đã khớp hoàn toàn; không dùng row number legacy để ghi lại. Marker bền vững được giữ sau khi job synced, còn Script Property tạm được dọn để tránh quota. Cơ chế này áp dụng cho `submitRows` và append `saveSheetRow`, gồm Danh mục.

### 17.1a. Append khoản vay Quỹ

- `addFundLoan` và `addFundLoanPayment` ghi note `VTDB_JOB:<jobId>` vào ô mã vay cột A sau append;
- trước append phải tìm đúng marker này và trả `idempotentReplay=true` nếu row còn tồn tại;
- trả vay phải validate lại mã, đối tác, dư nợ, overpayment và phạm vi `Không qua Quỹ` trên Sheet trong cùng script lock.

Xóa giao dịch Quỹ không dùng physical row delete. Payload chứa dấu vân tay row; worker so live row rồi clear A:M. Retry gặp row trống là replay, row khác dấu vân tay là conflict.

### 17.2. Save row

Payload gồm:

- `sheetName`;
- `rowIndex`;
- `rowData` mới;
- `previousRowData`.

Trước ghi:

- đọc row live;
- nếu đã khớp `rowData` mới, có thể coi là replay thành công;
- nếu không khớp `previousRowData`, từ chối do concurrent modification;
- nếu khớp dữ liệu cũ, thực hiện update.

### 17.3. Clear columns

Payload gồm:

- `sheetName`;
- `rowIndex`;
- `columnsToClear`;
- dữ liệu row trước đó.

Replay an toàn khi các cột đã trống và row identity vẫn phù hợp. Không chuyển sang physical delete.

## 18. Idempotency Thu chi

### 18.1. Client request ID

Frontend gửi `clientRequestId` cho batch add.

Validation:

- không quá 200 ký tự;
- chỉ ký tự thuộc pattern `[A-Za-z0-9._:-]`;
- dùng để tạo idempotency key queue.

### 18.2. Stable voucher

Voucher được tạo trước/ổn định trong payload job. Retry không tạo seed voucher mới.

Trước append:

- tìm các voucher trong `NHAP_THUCHI`;
- nếu đủ toàn bộ voucher, trả idempotent replay;
- nếu chỉ tồn tại một phần, từ chối để tránh batch nửa cũ/nửa mới;
- nếu chưa có, append toàn batch.

### 18.3. Batch rollback

Nếu lỗi trong direct/worker append sau khi đã ghi một phần batch:

- rollback vùng vừa chèn theo contract `FundService`;
- giữ formula/validation của vùng ngoài batch;
- trả lỗi để job retry/failed.

Rollback không thay thế voucher check; cả hai đều cần thiết.

## 19. Retry contract

### 19.1. Automatic retry

Worker retry khi:

- job còn dưới `max_attempts`;
- lỗi được ghi nhận;
- `next_run_at` được đặt lại.

Attempts tăng khi claim, không chỉ khi write bắt đầu.

### 19.2. Manual retry

`retryWriteJob(jobId)` dành cho admin/operator qua API hiện tại.

Manual retry phải:

- kiểm tra job tồn tại;
- chỉ reset trạng thái phù hợp;
- không xóa history/attempt context ngoài contract;
- vẫn đi qua atomic claim và idempotency khi worker chạy lại.

### 19.3. Không retry mù

Khi lỗi xảy ra sau Sheet write nhưng trước job update, operator phải kiểm tra:

- Developer Metadata hoặc voucher;
- Google Sheet row thực tế;
- job log/result;
- cache status.

Không tạo lại giao dịch bằng UI nếu job cũ chưa được đối soát.

### 19.4. Hủy job pending có lưu vết

`cancelWriteJob(jobId)` chỉ dành cho admin/operator và chỉ được phép khi job vẫn còn `pending`.

- update phải kèm điều kiện `id` và `status = pending` để tránh race với worker;
- không xóa row `write_jobs` hoặc log; trạng thái terminal dùng `failed` theo constraint hiện tại và `last_error` bắt đầu bằng `CANCELED_BY_OPERATOR:`;
- phải xóa lock/claim/worker, ghi thời điểm hủy và thêm `write_job_logs` với `details.canceled = true`;
- nếu job đã `processing` hoặc `synced`, từ chối hủy và yêu cầu đối soát Google Sheet;
- job đã hủy không được manual retry, không được hiển thị như lỗi hệ thống và không tạo notification lỗi;
- frontend hiển thị nhãn `ĐÃ HỦY`, giữ nội dung lý do nhưng không lộ marker kỹ thuật.

## 20. Pending state contract phía frontend

### 20.1. Transport jobs

Frontend có thể overlay job trạng thái:

- `pending`;
- `processing`;
- `failed`.

Không overlay job `synced` vào bảng nghiệp vụ vì dữ liệu thật phải đến từ Sheet/cache. Điều này tránh row đã bị xóa trực tiếp trong Sheet bị “sống lại” từ job history.

### 20.2. Optimistic rows

- Append: tạo row tạm chưa có `rowIndex` thật.
- Save: thay row cũ bằng dữ liệu mới tạm thời.
- Clear/delete: ẩn hoặc sửa row tạm thời.
- Pending row bị khóa edit/delete nếu chưa có identity thật an toàn.

### 20.3. Dashboard

Pending `NL_VanChuyen` có thể được merge vào latest trips để phản hồi nhanh. Nhãn trạng thái không được đưa vào ảnh báo cáo nếu UI đã quy định bảng export sạch.

### 20.4. Fund jobs

Pending fund transaction:

- hiển thị trong entry/job status;
- không cộng vào overview KPI;
- không merge thành transaction chính thức sau reload nếu chưa synced.

### 20.5. Sau synced

Frontend phải:

1. bỏ pending overlay;
2. invalidate browser/session cache liên quan;
3. reload Apps Script hoặc Supabase bundle mới;
4. render row thật có `rowIndex`/voucher/range đã xác nhận.

## 21. Sync sau worker write

### 21.1. `transport/submitRows`

Sau ghi:

- sync `manage_data_bundles.recent_500` cho sheet;
- sync manage month khi xác định được;
- `NL_VanChuyen`: sync dashboard/latest trips;
- sync report bundle tháng liên quan;
- có thể sync `Tất cả`.

### 21.2. `transport/saveSheetRow`

Month extraction phải xem cả:

- `rowData` mới;
- `previousRowData` nếu thay đổi tháng/ngày.

Cache cần làm mới có thể gồm cả tháng cũ và tháng mới.

### 21.3. `transport/deleteSheetRow`

Month extraction từ row bị clear. Sync:

- recent cache;
- tháng cũ;
- dashboard/report nếu `NL_VanChuyen`.

### 21.4. `fund/addFundTransactions`

Sau ghi:

- fund overview latest;
- fund transactions recent;
- overview/transactions từng tháng của payload;
- không mặc nhiên cần loan bundle nếu giao dịch không tác động loan data.

## 22. Trigger và scheduled sync

### 22.1. `syncRealtimeCache`

Contract:

- time-driven trigger mỗi phút sau khi cài;
- mỗi tick chạy một nhóm nhỏ;
- có runtime guard tránh chạy chồng;
- Transport và Fund scope được chia stage;
- ghi sync status.

Timer enqueue đầy đủ scope Transport/Fund để stage runner xử lý; không chạy batch safety trực tiếp. Runtime live thuộc context. Native RPC không có deadline cưỡng bức; interval không phải SLA.

### 22.2. `syncFullRealtimeCache`

Contract:

- thao tác thủ công/backfill;
- chạy startup/catalog, dashboard, reports, fund và manage bundles;
- có thể kéo dài nhiều phút;
- không cài làm trigger phút;
- không gọi trong request người dùng.

### 22.3. Transport Sheet triggers

Runtime401 kiểm identity/metadata rồi enqueue dưới ScriptLock. Candidate07/10: Transport/Fund onEdit/onChange dùng owner binding `triggerUid`→handler/event/workbook, chỉ ghi signal; thiếu/sai binding fail closed. onChange EDIT bỏ duplicate, internal temp INSERT/REMOVE_GRID skip. Worker kiểm input trước refresh; FORMAT không đổi read model không làm full refresh. Owner phải đăng ký lại binding khi unique IDs thay đổi; không expose hàm đăng ký qua HTTP registry.

### 22.4. Write job trigger

`installWriteJobTrigger()` cài trigger gọi worker. Trigger chỉ có ý nghĩa khi queue enabled và migration RPC đã tồn tại.

Không cài nhiều trigger trùng handler.

## 23. Freshness contract

### 23.1. Không có SLA tuyệt đối trong code hiện tại

Hệ thống dùng near-realtime/eventual consistency. `synced_at` phản ánh lần sync thực tế, không cam kết cache luôn mới trong một số giây cố định.

### 23.2. Freshness signals

Consumer/operator dùng:

- bundle `synced_at`;
- `sync_status`;
- write job status;
- audit result;
- live Apps Script read;
- Google Sheet trực tiếp.

### 23.3. Force refresh

`forceRefresh` thường bỏ qua một số cache backend/frontend, nhưng không tự động bảo đảm mọi Supabase bundle đã được upsert. Force read live và sync cache là hai thao tác khác nhau.

### 23.4. Stale cache response

Nếu cache tồn tại nhưng stale theo audit:

- frontend hiện không tự động chạy audit ở mọi read;
- operator có thể force live read hoặc sync hẹp;
- không sửa Google Sheet theo cached payload.

## 24. Cache invalidation contract

### 24.1. Runtime/report cache

`SheetService.invalidateCaches()`:

- tăng data/report version;
- xóa chunked/runtime caches;
- làm `SYS_ReportCache` cũ không còn khớp version.

### 24.2. Browser cache

Sau write/refresh:

- xóa session key theo prefix;
- tăng report cache epoch;
- bỏ cached payload có `ok:false`;
- reload nguồn thật sau job synced.

Dashboard/Báo cáo đang mở còn nghe metadata SSE `/publication-events/`. Event không mang payload nghiệp vụ; client chỉ dùng publication ID làm con trỏ và gọi lại `/dashboard-data/` hoặc `/report-data/` bằng same-origin session. SSE lỗi/đứt kết nối không xóa dữ liệu đang hiển thị; poll visible 30 giây tiếp tục làm safety net.

Lỗi đọc Quỹ gắn với năm, khoảng ngày và surface/query (tìm kiếm, trang, đối tác, nhóm danh mục khi phù hợp), tách khỏi lỗi lệnh ghi. Chỉ phản hồi còn hiệu lực được cập nhật dữ liệu/lỗi. Tải thành công cùng query hoặc range bao phủ phải giải quyết lỗi đọc tương ứng; không xóa lỗi lệnh ghi hay lỗi mới hơn ở query khác. Khi range chung lỗi, revalidation phải thử lại cả range với cache client được bỏ qua trước khi coi range đã hồi phục. Trạng thái tải của các yêu cầu chồng nhau được theo dõi độc lập.

### 24.3. Supabase cache

Supabase bundle không bị invalidated chỉ bằng cách tăng Apps Script cache version. Phải upsert bundle mới hoặc xóa bundle để frontend fallback.

### 24.4. Xóa cache

Nếu bundle sai:

- có thể xóa row/table cache theo runbook;
- không xóa Google Sheet;
- không xóa write jobs chưa đối soát;
- sau xóa, frontend fallback live hoặc chờ backfill.

## 25. RLS và bảo mật

### 25.1. Read policy

Sau migration authenticated cutover:

- anon không được đọc cache/queue;
- authenticated chỉ đọc các business read-model được cấp qua RLS khi `public.is_active_app_user()` true;
- `catalog_bundles`, `sync_status`, `write_jobs`, `write_job_logs` là server-only sau migration `015`; browser đọc qua same-origin proxy;
- `app_users` chỉ cho user đọc profile của chính mình theo policy;
- Apps Script/Vercel server dùng service role cho write/admin operation.

### 25.2. Browser limitations

Browser:

- được có Supabase URL và anon key;
- dùng user JWT cho REST read;
- không có service role key;
- không insert/update cache hoặc job trực tiếp;
- enqueue qua Apps Script API để backend validate.

### 25.3. RPC permissions

`claim_write_jobs`:

- revoke khỏi public/anon/authenticated;
- chỉ grant `service_role`.

Không mở RPC claim cho browser user.

## 26. Migration contract

Migration hiện theo thứ tự:

1. `001_report_bundles.sql`;
2. `002_realtime_cache.sql`;
3. `003_startup_catalog_cache.sql`;
4. `004_manage_data_cache.sql`;
5. `005_write_jobs.sql`;
6. `006_write_queue_hardening.sql`;
7. `007_auth_hardening.sql`;
8. `008_authenticated_read_cutover.sql`;
9. `009_shareholder_role.sql`;
10. `010–014` cho cache/auth notification và payroll explanation;
11. `015` server-only operational tables/atomic payroll replacement; `016` exhausted lease RPC; `017` payroll-v6 isolation; `018` service-role log sequence permissions;
12. `019` cache namespace; `020` workbook registry; `021` sync timeline; `022` generation outbox/RPC server-only; `023` foreground shadow lifecycle; `024` atomic Preview publication/invalidation; `025` Production publication audience; `026` exact orphan quarantine metadata/RPC.

Rules:

- không sửa migration đã apply;
- migration mới dùng số tiếp theo;
- phải tương thích dữ liệu hiện có;
- thay status/role constraint phải xử lý row hiện tại;
- RLS migration phải test anon/authenticated/service role;
- worker change phụ thuộc schema phải deploy sau migration tương ứng;
- rollback bằng migration mới hoặc feature flag, không xóa lịch sử migration.

## 27. Failure modes chính

### 27.1. Sheet write thành công, cache sync lỗi

Trạng thái:

- Google Sheet đã đúng;
- Supabase cache cũ;
- job có thể chưa `synced`.

Xử lý:

- kiểm tra idempotency marker;
- không append lại mù;
- sync hẹp cache;
- update/retry job theo evidence.

### 27.2. Enqueue thành công, worker không chạy

Trạng thái: job `pending`, Sheet chưa đổi.

Kiểm tra:

- write trigger;
- queue flag;
- RPC migration;
- `next_run_at`;
- service role config;
- worker log.

### 27.3. Job processing bị treo

Sau stale timeout, RPC có thể reclaim. Idempotency check bắt buộc vì worker cũ có thể đã ghi trước khi chết.

### 27.4. Partial fund voucher existence

Nếu một phần voucher batch đã tồn tại:

- không append phần còn lại tự động;
- đánh lỗi để đối soát;
- kiểm tra rollback/job history/Sheet.

### 27.5. Cache payload `ok:false`

- frontend reject và xóa session cache lỗi;
- fallback Apps Script;
- sync lại Supabase bundle sau khi sửa nguyên nhân.

### 27.6. Job `synced` overlay dữ liệu cũ

Không overlay `synced` jobs vào manage/dashboard. Dữ liệu chính thức phải đến từ Sheet/cache hiện tại.

## 28. Observability checklist

Khi kiểm tra một lỗi queue/cache:

1. Ghi lại action, module, sheet/year/month.
2. Xác định browser đang render cache, live hay optimistic data.
3. Kiểm tra `jobId` và status.
4. Kiểm tra attempts, last error và timestamps.
5. Kiểm tra `write_job_logs`.
6. Kiểm tra row/voucher/metadata trong Google Sheet.
7. Kiểm tra `sync_status` scope liên quan.
8. Kiểm tra bundle key và `synced_at`.
9. Chạy audit phù hợp nếu cần.
10. Force live read để xác định source data.
11. Sync hẹp cache.
12. Chỉ retry sau khi xác định idempotency guard sẽ xử lý đúng.

## 29. Quy tắc mở rộng cache

Khi thêm cache bundle mới:

1. Xác định rõ source of truth.
2. Chọn primary key ổn định.
3. Định nghĩa key namespace và normalize helper ở backend/frontend.
4. Định nghĩa payload owner và versioning strategy.
5. Tạo migration mới với RLS/trigger/index.
6. Chỉ service role được write.
7. Thêm frontend fallback live.
8. Định nghĩa sync sau write.
9. Định nghĩa scheduled/backfill sync.
10. Định nghĩa audit/freshness signal.
11. Định nghĩa rollback bằng feature flag/xóa cache.
12. Cập nhật tài liệu và test.

Không thêm cache nếu không xác định được invalidation/sync owner.

## 30. Quy tắc mở rộng queue

Khi thêm queued action:

1. Xác định tại sao request cần async.
2. Xác định action/sheet/module allowlist.
3. Thiết kế payload bất biến, đủ để retry.
4. Thiết kế idempotency key ở queue.
5. Thiết kế idempotency marker/check tại source of truth.
6. Thiết kế optimistic UI và restore after reload.
7. Xác định concurrent modification rule.
8. Cấm queue nếu physical identity không ổn định.
9. Định nghĩa worker result.
10. Định nghĩa cache/report sync sau write.
11. Định nghĩa partial failure/rollback.
12. Thêm feature flag riêng và mặc định an toàn.
13. Test double-click, retry, stale worker và timeout sau write.
14. Test role/proxy enforcement.
15. Cập nhật API/data-flow/runbook docs.

## 31. Contract test tối thiểu

Queue/cache change phải kiểm tra:

- migration syntax/constraint/RLS;
- atomic claim dùng `FOR UPDATE SKIP LOCKED`;
- unique idempotency index;
- action allowlist và feature flag;
- queue disabled behavior;
- duplicate enqueue trả cùng logical job;
- duplicate worker execution không ghi trùng;
- queued save từ chối stale row;
- queued physical delete bị từ chối;
- fund voucher full replay/partial conflict;
- pending không vào KPI;
- synced job không overlay row;
- cache key backend/frontend khớp;
- payload `ok:false` fallback;
- sync đúng recent/month/dashboard/report;
- anon bị RLS chặn;
- authenticated active user đọc được;
- shareholder không gọi queue/audit action qua proxy.

## 32. Trạng thái tài liệu

- Loại tài liệu: cache và write queue contract hiện trạng.
- Phạm vi: Supabase schema, Apps Script sync/worker, frontend cache/pending state và RLS liên quan.
- Nguồn kiểm chứng: `SupabaseService.gs`, `next-shell/components/entry/`, `next-shell/components/cashflow/`, `next-shell/lib/platform/`, Supabase migrations và contract tests.
- Cập nhật contract Transport stage/lease/trigger: 2026-10-06; trạng thái live và giới hạn tại context.
- Cần cập nhật khi: thêm/đổi bảng, key, payload, sync step, feature flag, job action/status, retry, idempotency, RLS hoặc pending UI behavior.

### Quỹ · checkpoint 4 trên local và QA

Ba biểu mẫu trả công nợ, trả vay và phân bổ sử dụng chung phiên bản thư viện khóa với standalone. Chỉ bật trên bản sao QA đã đối chiếu ID, năm và múi giờ. Cấu hình Document Properties của dự án gắn tệp dùng `FUND_PAYMENT_BINDING_V1` chứa hai chuỗi `book` và `year`. Standalone dùng `FUND_PAYMENT_BRIDGE_ENABLED` cùng `FUND_REFRESH_EVENTS_ENABLED`. Tăng tốc cần thêm `FUND_COMMITTED_FAST_ADMISSION_ENABLED`. Mặc định tắt. Không cấu hình khóa Supabase trong biểu mẫu hoặc thư viện.

- Trước khi ghi số liệu, khóa chung bảo vệ nhật ký cục bộ và trạng thái chờ của workbook. Chỉ công bố UUID sau flush và đọc lại đúng dòng. Thư viện chỉ giữ tọa độ ô, tháng, mã kiểm tra hoặc UUID và thời điểm. Mỗi tháng giữ phiên bản mới nhất riêng cho công nợ và vay. Việc gộp chỉ an toàn với tác vụ đọc lại đầy đủ. Không dùng mốc này để đếm giao dịch hay gửi thông báo từng phiếu.
- Standalone sao chép biên nhận vào outbox bền vững trước khi tiến con trỏ theo năm và workbook. Không xóa trạng thái chung. ACK sự kiện sau khi xếp việc Quỹ và nhánh Vận tải liên quan. Chỉ một ô xác nhận đơn khớp đúng tọa độ, thời gian và biên nhận mới đủ điều kiện chờ 3 giây từ khi xác minh. Lô lẫn sửa tay, nhiều lần bấm cùng ô, thay đổi cấu trúc và lô chưa đọc hết giữ 15 giây. Không hạ hạn chờ đã có hoặc thời gian retry.
- Khi gặp giao dịch chờ xác minh giữa lúc lập kế hoạch hoặc đọc nguồn, worker bỏ bản chụp chưa dùng được và lưu lại phạm vi công việc. Có thể nhận lại sau 3 giây khi có lượt chạy. Cơ chế này không tạo trigger hay bảo đảm web cập nhật trong 3 giây.
- Nếu mất phản hồi trước xác nhận, chỉ dùng `reconcilePaymentSignal_` trong dự án gắn đúng tệp sau khi đối chiếu yêu cầu chờ. Hàm kiểm tra lại nội dung, tháng, công thức và mã gốc dưới khóa, chỉ ghi metadata. Thiếu dòng, sai số liệu, mất liên kết hoặc biên nhận ở trạng thái khác phải dừng để đối chiếu. Không xóa thủ công cờ chờ hoặc nhập lại để thử.
- Khi hoàn nguyên, ngừng nhập trên bản thử, xử lý các yêu cầu treo, xác nhận outbox và hàng đợi đã hết, kiểm tra phiên bản cache trước khi bỏ liên kết ở hai phía. Không tắt kiểm tra khi đang có giao dịch chưa rõ trạng thái.

### Quỹ · checkpoint 4.2, chỉ thử trên local và QA

`FUND_PAYMENT_TICK_ENABLED` mặc định tắt. Khi bật cùng bốn cờ `FUND_PAYMENT_BRIDGE_ENABLED`, `FUND_REFRESH_EVENTS_ENABLED`, `FUND_COMMITTED_FAST_ADMISSION_ENABLED` và `FUND_POST_WRITE_TICK_ENABLED`, handler installable có thể nhận một lượt Quỹ sau khi đã lưu sự kiện bền vững. Không đăng ký trigger mới cho cơ chế này. Không thay đổi xử lý các lệnh web, job hoặc Vận tải.

- Chỉ áp dụng cho một ô xác nhận TRUE ở BC_THUCHI cột V từ dòng 19, BC_VAY cột N từ dòng 6 hoặc PHANBO_VAY F4. Đối chiếu workbook, năm, mã sự kiện, tọa độ và mốc xác minh. Chờ ngoài khóa, tối đa sáu lần đọc biên nhận với năm khoảng nghỉ 1,5 giây. Giữ thời gian chờ sau xác minh 3 giây. Giao dịch tới trễ hơn hoặc đã được lịch phút tiếp nhận tiếp tục qua cơ chế thường.
- Lượt sớm dùng khóa và quyền giữ việc hiện có. Kiểm tra lại cờ, năm/tệp, hàng đợi, biên nhận và generation trước khi nhận. Tránh dùng hết ngân sách 45 giây tính từ khi handler bắt đầu. Đây là giới hạn mềm do lệnh Google đang chạy có thể kéo dài. Dừng tại mốc background, lưu tiến độ để lịch định kỳ hoàn thành các tháng còn lại. Không thay đổi lượt luân phiên hoặc nhận công việc housekeeping từ handler.
- Khi thử bị lỗi, sự kiện đã ghi hoặc công việc đã xếp vẫn là đường khôi phục. Không phát lại giao dịch. Để ngừng lượt sớm, tắt riêng cờ mới và để lịch hiện hữu tiếp tục xử lý. Không xóa lease, cursor hay biên nhận.
