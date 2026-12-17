# PROJECT_CONTEXT

Current-state handoff duy nhất. Khi bắt đầu phiên mới, đọc toàn bộ `AGENTS.md`, file này và `git status --short`; dùng [router](docs/ai/AI_START_HERE.md) cho tài liệu chuyên biệt. Cập nhật 16/12/2026 ICT. Lịch sử checkpoint trước 16/12 nằm trong Git history và nhánh `snapshot/codex-wip-20261215` (bản PROJECT_CONTEXT dài cũ), không phải trạng thái hiện tại.

## 1. Dự án và module

- Apps Script Web App standalone; Next.js/Vercel là lớp giao diện và API. Google Sheets vẫn là source of truth, Supabase giữ Auth/read model/cache/queue/thông báo.
- Hai module nghiệp vụ độc lập: Vận tải và Thu chi/Quỹ. Mỗi năm dùng một cặp workbook riêng; không gộp file, đổi tên sheet/thứ tự cột hoặc sửa công thức trực tiếp.
- Năm 2026 bắt đầu dữ liệu từ 05/2026 và đang `active`. `VanTaiDongBac_2027` cùng `ThuChiDongBac_2027` đã tạo, audit đạt 0 blocker/0 warning và đang `ready`/chỉ đọc. Chưa kích hoạt 2027.

## 2. Kiến trúc hiện tại (Production 16/12/2026)

- **Mã nguồn đúng với Production là nhánh `release/prod-20261216`.** Từ 12/12 Production được deploy từ working tree chưa commit; nhánh này dựng lại đúng nguồn đó:
  - Giao diện/API Next.js: khớp byte với bản Vercel Production `dpl_9nX1NmS4SYgq7DRKoSwYsAaat3qf` (CP2 Quỹ/Công nợ 12/12). Dựng lại từ `artifacts/fund-cp2-production-20261212/release-source.json`, tree SHA256 `1687d419438e62c39d6c056f5056a5507c423752d0a83379ff6c0b1b7af32fcb` khớp; chỉ `PROJECT_CONTEXT.md` (tài liệu) khác.
  - Apps Script: 81 file đúng **version 468** đang chạy (commit 59e982f).
- **Vercel:** `dongbac.vercel.app` → `dpl_9nX1NmS4SYgq7DRKoSwYsAaat3qf`, ghi mở. Rollback UI gần nhất `dpl_4m2k98UBw2D6NggXPjqZFeq11H6r`. Preview chỉ qua `npm run deploy:preview`.
- **Apps Script:** deployment Production `AKfycbwCew3wyCiZEZq66i5m7JGhDuAZouMJHv61JmjfeA7TAbGCCUxATntR9TjkO6TUlNUtkw` = version **468** (17/12 11:56); timer chạy HEAD = cùng nội dung 468. Preview deployment `AKfycbxZ79e_10-DTkPZI8dMz69v5J6iMccR52S8bqWpl7EYCUru-5T_URD4fn7NrkexOY85` vẫn 462. Rollback: chọn version cũ (467 → 462) trong Quản lý triển khai **và** dán lại file tương ứng vào HEAD, vì timer chạy HEAD.
- ID ổn định (Supabase/Vercel project/Apps Script script ID) do `config/environment-identity.json` sở hữu.
- Luồng chính: Browser → Next/Vercel API → Apps Script API-only → Google Sheets. Sửa trực tiếp trên Sheet: onEdit ghi tín hiệu → timer `syncRealtimeCache` mỗi phút (giây :33) và `reconcileSyncGenerationShadow` (giây :22) xử lý → Supabase → web.
- Registry `workbook_contexts` (migration `020`) định tuyến cặp workbook theo năm; cache/queue/lease/cursor mang namespace năm.

## 3. Checkpoint gần nhất — tốc độ đồng bộ 15–16/12/2026

Mỗi bản sửa chỉ đổi Apps Script, đã chạy test đầy đủ, được người dùng duyệt riêng trước khi lên Production. Chuỗi commit: `69b87b3` (baseline 462) → `efc8374` → `b62a5ca` → `b50331b`/`3baca19`/`1d031f6` → `541b144` → `bbc0b35`.

| Version | Thay đổi | Đo thật trên Production |
|---|---|---|
| 463 | Quỹ: Tổng quan lên trước danh sách; đọc nguồn 1.000 dòng/bước (thay 200); 20 bước/lượt | Phần xử lý Quỹ ~11 phút → ~46 giây (đọc nguồn 23 giây) |
| 464 | Vận tải: bảng tháng Vận hành trước `recent_500` | NL_VanChuyen: bảng tháng 344 → ~111 giây |
| 465 | Lượt timer chờ lượt trước/khóa (tối đa 35 giây) thay vì bỏ cả phút | Không còn lượt bị bỏ qua; log `realtime_tick_waited_ms` |
| 466 | Probe kiểm tra đúng sheet vừa sửa trước | Chưa đo (cần lần nhập NL_TaiXe) |
| 467 | Sau khi sửa Quỹ, lượt kế tiếp ưu tiên Quỹ (thay vì Vận tải) | Chưa đo (cần lần nhập Quỹ) |
| 468 | Sheet vừa sửa tay chạy trước việc chỉ đến từ lượt kiểm tra định kỳ (poll) hoặc downstream | Chưa đo |

Số đo 16/12 (trước 466/467): báo cáo sau nhập Dầu 40 giây (trước đó 337 giây); báo cáo sau NL_VanChuyen 107 giây (do lượt bị bỏ, đã sửa ở 465); Tổng quan Quỹ 234 giây (do chờ Vận tải, đã sửa ở 467); NL_TaiXe: báo cáo 131 giây, bảng Tài xế 423 giây.

Số đo 17/12 NL_TaiXe (sau 466/467, trước 468): báo cáo 49 giây (bản cuối 69 giây), bảng Tài xế tháng 150 giây. Chậm còn lại: việc poll Quỹ chen trước ~24 giây (sửa ở 468); mỗi lượt chờ lượt trước 13–33 giây vì Sheets tính lại công thức khi đang nhập. Việc B (tách bảng lương) đã bỏ: ~30 giây là chờ Sheets tính công thức, không tách được bằng code.

## 4. Checkpoint tiếp theo

1. Đo lại khi người dùng nhập Quỹ và NL_TaiXe để xác nhận 466/467 (mục tiêu ~1 phút sau khi nhập xong).
2. NL_TaiXe: dựng báo cáo có tính lương mất ~2 phút (reconciler claim → publish). Đo riêng phần lương/giải trình, đề xuất tách khỏi bước công bố nhanh; cần test đối chiếu số tiền.
3. Giao diện: màn hình tự đọc lại mỗi 15–30 giây nên có thể chậm thêm tới 30 giây sau khi dữ liệu đã có; sửa phía Vercel, deploy qua `npm run deploy:preview` rồi production theo AGENTS.md.
4. Bước `manage` (`recent_500`) từng mất 51 giây; Dashboard Vận tải ~27 giây; probe đọc toàn bộ values/display/formulas của 23 sheet mỗi lần sửa.
5. Các thay đổi Codex 13–15/12 (nhiều cờ mặc định tắt cho Quỹ/Vận tải, tài liệu đo) chưa từng lên Production; giữ ở `snapshot/codex-wip-20261215`, chỉ đưa lại từng phần khi có số đo chứng minh và phê duyệt riêng.

## 5. Kiến trúc đích

- [TARGET_ARCHITECTURE](TARGET_ARCHITECTURE.md) sở hữu đích dài hạn. Vận tải và Thu chi tiếp tục tách workbook theo năm; Supabase định tuyến/lưu read model nhưng không thay Sheets làm source of truth.
- [SYNC_SLO_TARGET](docs/architecture/SYNC_SLO_TARGET.md) sở hữu target hai lane: durable event → foreground → atomic Dashboard/report publication; minute tick giữ background/safety fallback. Với sửa trực tiếp trên Sheet, sàn thực tế ~25–45 giây chờ timer phút của Google trước khi xử lý.
- Chuyển năm là cutover ghép cặp Vercel + Apps Script + Supabase + hai workbook, có pause/drain/audit/token và rollback. Không copy webapp vào từng Sheet.
- Read model giao dịch Thu chi dùng manifest versioned và page bất biến theo tháng; reader phải fail closed khi coverage/version không đồng nhất.

## 6. Rủi ro và gate

1. Không deploy giao diện từ `main` hoặc từ working tree cũ: giao diện Production chỉ có trong `release/prod-20261216`. Deploy từ nguồn khác sẽ làm mất CP2 Quỹ/Công nợ đang live.
2. Apps Script deploy qua trình soạn thảo: file lớn (`SupabaseService.gs`) cần ~10 giây để lưu; luôn tải lại và đối chiếu hash 81 file trước khi tạo version.
3. Bộ test: 1130/1130 pass (17/12, đã sửa 11 test cũ lệch với Production).
4. Migration journal đã chạy: không rollback Apps Script đơn lẻ về trước 434; job protected `NL_TaiXe` row 1825 (`web-9313…`) fail-closed từ 04/11, không retry hoặc sửa tay.
5. Public-history rewrite trước đây đổi SHA remote; clone cũ phải rebase/clone lại, không push lịch sử cũ.
6. Preview Vercel chỉ qua `npm run deploy:preview`; production chỉ qua `npm run deploy:production` (prepare/activate) với phê duyệt riêng; không đổi alias `dongbac.vercel.app` bằng tay.
