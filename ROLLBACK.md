# ROLLBACK

## 1. Nguyên tắc

- Rollback presentation bằng deployment Vercel bất biến đã lưu; không rebuild source cũ.
- Rollback Apps Script bằng version còn lưu trên đúng production deployment ID; không tạo URL mới tùy ý.
- Google Sheets là source of truth. Không rollback bằng cách restore toàn workbook nếu có thể ghi đè dữ liệu nghiệp vụ mới.
- Migration Supabase đã chạy là bất biến; rollback ưu tiên code/feature flag hoặc migration mới.
- Mọi rollback production cần phê duyệt rõ, trừ tình huống đang trong chính cửa sổ cutover đã được phê duyệt và gate bắt buộc thất bại.

## 2. Baseline rollback hiện hành

ID/version/baseline hiện hành do [PROJECT_CONTEXT](PROJECT_CONTEXT.md) sở hữu; xác minh lại READY/live trước thao tác. R8 rollback ghép cặp, journal và migration theo [runbook](docs/operations/R8_REMEDIATION.md).

## 3. Vercel rollback

1. Ghi lại deployment ID và health fingerprint hiện tại.
2. Xác minh target rollback READY và có đúng Production environment.
3. Chỉ đổi alias `dongbac.vercel.app` trong checkpoint rollback được phê duyệt.
4. Smoke root, routes, session 401, manifest/service worker và health.
5. Authenticated smoke module bị ảnh hưởng.
6. Kiểm tra log 5xx và fingerprint.
7. Ghi kết quả vào `PROJECT_CONTEXT.md`.

Không sửa alias Preview để chữa Production và không promote deployment đóng gói Apps Script Preview sang Production.

## 4. Apps Script rollback

1. Xác minh production deployment ID canonical.
2. Update cùng deployment đó về code version rollback đã lưu.
3. Chờ propagation rồi kiểm tra direct health nhiều lần.
4. Kiểm tra health qua Vercel và fingerprint đúng deployment production.
5. Không dùng `@HEAD` hoặc tạo deployment ID mới nếu chưa được phê duyệt.

HTTP 403 có thể là `deployment_access_denied`, không mặc định là OAuth. Nếu gặp lại, chạy `diagnoseSyncAuthorization()` bằng đúng owner/deployer rồi xác minh authorization status, live execute-as/access và Executions; không chữa bằng cách đổi production alias hoặc dùng Preview endpoint.

## 4.1. Firebase Hosting rollback

Firebase site `vantaidongbac-apps-script-api` chỉ chứa các trang OAuth/pháp lý trong `public/oauth`; không chứa webapp hoặc API.

1. Mở Hosting release history của đúng Firebase project và xác minh version trước đó.
2. Roll back release Hosting trong Firebase Console, hoặc deploy lại một Git revision đã xác minh bằng `firebase deploy --only hosting --project vantaidongbac-apps-script-api`.
3. Kiểm tra HTTP 200 cho `/`, `/privacy`, `/terms` và thẻ `google-site-verification` vẫn tồn tại.
4. Không xóa site/domain hoặc thẻ xác minh khi OAuth Branding còn dùng các URL này; việc mất xác minh có thể làm cấu hình OAuth không còn hợp lệ.
5. Firebase rollback không được đổi alias/deployment của Vercel hoặc Apps Script.

## 5. `SYS_ReportCache` retirement

Tab đã retired bằng migration có guard. Không tạo lại thủ công.

Nếu cần điều tra/restore:

1. có phê duyệt restore riêng;
2. xác minh backup file ID và fingerprint trong `PROJECT_CONTEXT.md`;
3. chạy dry-run restore của `ReportCacheRetirementMigration.gs`;
4. xác minh workbook live chưa drift và Supabase exact-version gate;
5. dùng one-shot approval;
6. hậu kiểm tên/ID/thứ tự/công thức và Report parity.

Không restore toàn workbook vì có thể ghi đè dữ liệu nghiệp vụ phát sinh sau backup.

## 6. Supabase/cache/queue

- Không xóa hoặc sửa migration đã apply; lịch sử live tại [context](PROJECT_CONTEXT.md). Thay đổi ngược schema/quyền phải dùng migration forward với phiên bản tiếp theo.
- Nếu read cache lỗi, ưu tiên rollback runtime/candidate; Google Sheets vẫn là nguồn đối soát.
- Không retry hàng loạt write jobs khi chưa biết job nào đã ghi Sheet; dùng exact job ID/idempotency marker.
- Queue cleanup phải scope đúng project canonical và lưu bằng chứng trước/sau.
- Cron cảnh báo Quỹ cũ rollback bằng tắt `FUND_LOW_BALANCE_ALERT_ENABLED`. Pipeline đa nguồn rollback tức thời bằng Script Property `NOTIFICATION_DISPATCH_ENABLED=false`; không xóa subscription, preference, baseline hoặc rule state.
- Giải trình lương rollback runtime bằng Apps Script/Vercel deployment trước Step A; bảng `payroll_explanation_bundles` server-only có thể giữ nguyên vì browser không có quyền trực tiếp. Sau khi `015` đã apply, nếu cần khôi phục quyền/schema phải dùng migration forward `016+`; không sửa hoặc chạy ngược `014`/`015`.

## 7. Data rollback

- Không xóa dòng vật lý trong các sheet có formula/helper/bảng phụ; Vận hành dùng clear-only đúng business columns.
- Trước data migration destructive: backup riêng, dry-run, fingerprint, exact target và one-shot approval.
- Sau rollback: đối chiếu Sheet, Supabase bundle, queue và UI authenticated.

### Publication ordering sau migration028

- Release Sync1 ngày08/12/2026 đã có canonical compatible immutable **458** (full81 hash khớp seal); candidate459/HEAD81 và schema028029 là baseline sau cutover. Khi containment cần thiết, giữ owner publication control/ledger/schema, chuyển **cả HEAD và các API writer** sang gói tương thích trong window được duyệt và tắt foreground theo đúng snapshot/contract. Không dùng457/456 thiếu reservation. Live state và các gate đang mở do PROJECT_CONTEXT sở hữu; evidence `artifacts/sync1-production-window-20261208/`.
- Khôi phục UI FoJ lúc17:45 bằng phase `rollback` của record maintenance chỉ mở lại web admission; backend vẫn459 và DB vẫn028029/epoch2. Không đọc tên phase này thành đã rollback schema/runtime.

- Migration028 là compatibility boundary cho mọi report writer, gồm shared HEAD và immutable API. Khi đã apply, thiếu reservation sẽ chặn publication; rollback đơn lẻ về source455/456 không phục hồi worker.
- Trước apply phải có backup metadata/baseline exact version, reviewed migration và candidate reservation-aware, bản rollback tương thích cùng contract; pause/drain publisher trong cửa sổ Production đã được duyệt. Chưa có quyền live từ việc chuẩn bị candidate local.
- Nếu gate fail trước apply: bỏ candidate local/không rollout, live giữ nguyên. Nếu sau apply: giữ schema/guard/ledger, phục hồi candidate runtime tương thích hoặc forward-fix, xác minh queue/cursor/lease và exact source version trước khi resume. Không drop guard, clear reservation/queue, restore workbook hoặc upsert payload cũ để mở lại ghi.
- Tắt foreground bằng flag chỉ dừng lane đó; legacy/live-compute cũng phải giữ adapter reservation. Muốn khôi phục contract DB cũ cần migration forward và phê duyệt riêng vì tái mở race cũ.
- Fallback legacy-only sau028 phải giữ adapter reservation trong ReportSyncService, SheetService, SupabaseReportCacheRepository và SupabaseService; tắt cả hai flag foreground shadow/publication, drain execution cũ rồi kiểm tra lại. Gói source local hoặc test VM không thay thế version Apps Script bất biến và HTTP/copy QA. Fallback này vẫn dùng adapter chung, nên lỗi trong adapter cần containment/forward-fix.
- Rollback quyền không dùng `GRANT ALL` hoặc đổi default ACL toàn schema. Trước correction phải lưu ACL trực tiếp, grantor/grant option và quyền thừa hưởng; transaction lỗi phải rollback toàn bộ. Nếu thu hồi trực tiếp nhưng effective privilege vẫn còn qua role/PUBLIC, dừng để điều tra, không `CASCADE`. Chỉ phục hồi quyền nhỏ nhất cho caller đã xác minh, bằng migration forward và phê duyệt tương ứng.
- Kiểm ACL bằng catalog đầy đủ (`aclexplode`) và effective privilege; không chỉ liệt kê bảy quyền bảng cũ vì sẽ bỏ sót `MAINTAIN`. History registration của migration mới phải cùng transaction với DDL; không chạy lại migration cũ để lấp khoảng trống history khi object đã có.
- Candidate029 bootstrap cổng publication đóng. Sau apply batch028+029, giữ control/epoch/schema và dùng owner-only setter với expected epoch, reason và transaction COMMIT rõ; xác minh lại state bằng session mới. Pause commit đã drain transaction publication, không có nghĩa mọi execution Apps Script đã dừng. Không auto-resume theo TTL; không gọi setter qua service/browser hoặc cấp thêm EXECUTE để chữa lỗi.
- Fallback legacy-only tương thích029 cần thêm SupabaseHttpClient nhận diện423 là deferred; dùng baseline live đã xác minh +5 overlay, hai foreground flagfalse. Gói đã rebase457 giữ CatalogService/TransportRefreshWorker và planner5 của checkpoint nguồn dầu; manifest và trạng thái QA hiện hành do PROJECT_CONTEXT sở hữu. Gói zip/hash và VM/HTTP local không thay version Apps Script bất biến/Google runtime QA. Khi gate lỗi sau migration, giữ cổng đóng và xử lý compatible rollback/forward-fix; không trả baseline456/457 đơn lẻ, drop guard hoặc khôi phục quyền rộng để mở publication.
- QA HTTP của gói đã đóng riêng dùng `npm run test:publication:http -- --source-dir=artifacts/<candidate> --fallback-dir=artifacts/<fallback> --record-dir=artifacts/<record>`. Báo cáo phải ghi hash đúng source candidate/fallback đã thực thi. Gói baseline Production vẫn chứa default workbook Production trong AppConfig; không push nguyên gói vào canary khi chưa chốt target, cấu hình nguồn tổng hợp và gate ngăn truy cập Production.


- Khi nghiệm thu trên QA standalone, đối chiếu riêng runtime và manifest môi trường: runtime phải nguyên byte theo seal; QA manifest có thể khóa `MYSELF` và scope tối thiểu. Không dùng QA manifest thay Production hoặc suy rộng QA không có Drive scope thành chứng nhận workflow Drive/chuyển năm. Google IDE có thể chuẩn hóa thứ tự khóa/newline manifest: ghi rõ raw hash và JSON semantic parity, không che runtime drift.
- Native health trên immutable URL và native business execution trên matching HEAD là hai bằng chứng khác nhau; report phải nêu đúng nơi thực thi. Trước/sau rehearsal phải xác minh đủ file/hash, executor/access, source version và scope/lease; helper chuẩn bị phải được loại khỏi full package trước tạo immutable version. Gói fallback đã tạo trên QA không tự tạo canonical Production version; trong cửa sổ được duyệt phải tạo fallback tương thích ở canonical khi publication đóng, rồi candidate, trước resume. Nếu thất bại, giữ containment và forward-fix.
- Khôi phục UI sau bảo trì không đồng nghĩa rollback backend/schema: có thể trả alias về chính immutable UI đã duyệt khi canonical API URL vẫn giữ và reader còn tương thích. Chỉ mở ghi sau paired backend/reader/role/queue/version gates và owner resume COMMIT; kiểm lại `businessWritesPaused=false`. Không rollback API về writer thiếu reservation sau028/029 chỉ vì dùng phase `rollback` để khôi phục UI.


### P2 producer dispatch (030–031)

- Tắt hai cờ foreground và cờ generation shadow nếu cần containment; lưu snapshot trước và khôi phục chính xác sau gate. Chờ/drain execution đang chạy, không clear primary signal, queue, cursor, lease hoặc journal.
- Giữ030031/history/ordering/epoch.031 ngăn request legacy/webapp sweep scope khác nên không phục hồi function023 rộng theo năm/module để rollback P2. Fallback runtime phải tương thích028029; current canonical fallback và approved deployment do context sở hữu.
- Gói P2 QA candidate/fallback có runtime nguyên byte và private manifest; immutable QA5/6 không phải canonical Production version. Native builder rehearsal trên matching HEAD và health trên immutable URL phải báo riêng. Không push root mixed; chỉ dùng seal đã kiểm hash và manifest đúng môi trường.
- Correction031 được bổ sung sau khi QA030 đã apply; giữ nguyên checksum030. Chỉ tạo version/runtime mới khi runtime bytes thay đổi, không dùng rollback ứng dụng để bỏ migration bảo vệ scope.

## 7.1. Rollback chuyển năm

Theo [YEAR_ROLLOVER](docs/operations/YEAR_ROLLOVER.md): nếu copy file thứ hai lỗi, service chỉ Trash file mới của chính lượt đó. Nếu transform/audit lỗi sau đăng ký, giữ context `failed` và hai bản sao để điều tra; không tạo lại hoặc xóa tay. Activation lỗi khôi phục properties/trigger nguồn; RPC registry là transaction. Sau activation thành công, giữ pause, rollback deployment và exact properties/trigger bằng cửa sổ duyệt, rồi forward-correct registry. Giữ migration 019–020, cache namespaced, row, signal, queue và journal; không restore toàn workbook. Nếu năm đích đã nhận dữ liệu nghiệp vụ, phải đối soát exact job/row trước khi đổi năm hoạt động.

## 8. Trạng thái tài liệu

- Loại: `CURRENT` rollback runbook.
- Ngày hệ thống lại: 2026-08-10.
- Deployment/source hiện hành: `PROJECT_CONTEXT.md`.
