# Điều phối ghi Quỹ trên QA

`Code.js` là mã riêng của một thư viện Google Apps Script. Cả hai dự án phải tham chiếu cùng một ID thư viện và cùng phiên bản cố định dưới tên `FundWriteGate`. Nếu chép Code.js thành hai tệp độc lập thì hai khóa sẽ khác nhau. Xem [quy tắc chia sẻ tài nguyên của thư viện Apps Script](https://developers.google.com/apps-script/guides/libraries).

`FundWriteCoordinator.gs` ở thư mục gốc là lớp gọi thư viện. Dự án gắn bảng cần có cùng mã điều phối. Dự án web đã đăng ký cần đặt thuộc tính `FUND_WRITE_GATE_REQUIRED=true` để từ chối ghi khi mất thư viện. Khi chưa có thư viện và chưa có thuộc tính này, đường web giữ khóa cũ. Biểu mẫu mới yêu cầu thư viện. Không dùng cấu hình chỉ một bên có khóa chung cho việc nhập liệu.

## Phạm vi

- Luôn lấy khóa dự án hoặc tài liệu trước rồi mới lấy khóa thư viện. Thời gian chờ tối đa tính chung cho hai bước. Ghi xong, gọi flush trước khi nhả khóa chung và cuối cùng nhả khóa cục bộ.
- Chỉ giữ khóa khi chọn dòng, kiểm tra, ghi và xác nhận giao dịch. Hàng đợi đồng bộ và gửi thông báo nằm ngoài phần này. Người sửa thẳng ô hoặc mã không gọi bộ điều phối vẫn có thể thay đổi dữ liệu.
- Cùng một thư viện tuần tự hóa các lượt ghi cho tất cả các năm cùng sử dụng nó. Cần đo mức tranh chấp dưới tải trước khi đề xuất phát hành.
- Phải kiểm tra quyền truy cập thư viện cho đúng người dùng của biểu mẫu và thời hạn thực thi onEdit. Không đưa khóa dịch vụ hoặc dữ liệu giao dịch vào thư viện.

## Khi có lỗi

1. Nếu không lấy được khóa và chưa bắt đầu ghi, giữ nguyên nội dung biểu mẫu. Sau khi khóa được nhả, kiểm tra mã và số tiền rồi xác nhận lại cùng lần nhập.
2. Nếu có cảnh báo cần đối chiếu, ngừng gửi lại. Dùng `pendingFundPayments_()` trong ngữ cảnh tài liệu gắn bảng để lấy mã, loại biểu mẫu, dòng đầu và số dòng. Kiểm tra nguồn, công thức và mã yêu cầu của từng dòng. Dòng có thể đã dịch chuyển. Đối chiếu thêm bản ghi job và phiên bản cache trước khi kết luận.
3. Nếu đã ghi đủ, không tạo thêm khoản thanh toán. Nếu trống, thiếu hoặc khác nội dung, giữ nguyên nhật ký và chuyển cho người phụ trách đối soát. Chưa có thao tác tự động gỡ mục treo. Không xóa cả kho thuộc tính.
4. Khi cần quay lui, tạm dừng cả hai nguồn ghi và chờ các lượt đang xử lý kết thúc. Hoàn nguyên cả hai mã nguồn và manifest về cùng mốc, đối chiếu nhật ký và dữ liệu trước khi cho phép ghi lại. Không tháo thư viện trong lúc chỉ một dự án đã quay lui.

## Kiểm thử local

Chạy `node --test tests/fund-write-coordinator.test.js tests/fund-bound-payments.test.js tests/r8-fund-intent.test.js`. Các bài này mô phỏng thời điểm tranh chấp và lỗi sau ghi. Cần thêm phép thử bằng hai phiên người dùng trên Google QA để kiểm tra quyền và thời gian xử lý thực.

## Múi giờ và mã yêu cầu

Các đường đã đăng ký kiểm tra độ lệch UTC hiện tại của dự án và workbook phải cùng là +07:00. Kiểm tra không tự thay đổi cấu hình. Tên Asia/Saigon và Asia/Ho_Chi_Minh đều được chấp nhận. Trước khi bật, kiểm tra thêm múi giờ tệp, dự án web và từng dự án gắn Sheet. Dừng khi có chênh lệch và xác minh lịch sử ngày trước khi đề xuất chỉnh giờ.

Bản thử giữ dấu nội dung 10 phút và giữ biên nhận cho cùng mã yêu cầu 24 giờ, chia theo ký tự đầu của UUID. Mục chưa rõ kết quả không tự hết hạn. Khi khóa sổ tạm hoặc vùng biên nhận đầy, từ chối trước khi ghi và kiểm tra nhật ký. Một lần nhập lại ngày có thể tạo mã mới. Phân biệt thao tác nhập mới với việc bấm xác nhận lại mà không thay trường ngày.
