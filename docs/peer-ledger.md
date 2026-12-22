# OpenRead · 45 mục nghiệm thu

[Phạm vi và cách tái hiện](unified-peer.md) · [Bộ thử và điều kiện thực địa](peer-trials.md) · [Đặc tả](../protocol/README.md)

**29 đạt trong phạm vi ghi rõ, 11 một phần, 5 chờ điều kiện.** Đây là kết quả cục bộ của nhánh `work/unified-peer`. Chưa phê duyệt phát hành. Mỗi mục có căn cứ và bước tiếp theo. Mục đã đánh dấu không đại diện cho kiểm định an toàn hay kết quả WAN.

Mười mục cũ đã đánh dấu được đối chiếu lại gồm 5, 6, 10, 11, 16, 17, 18, 33, 34, 35. Mốc trước là `04377f0`. Các mã ngắn chỉ lần thêm thay đổi hoặc mốc đo. Bản trước `b631c6f` bổ sung chào lại khi phân vùng sau các lượt `cd736bc`, `528cab2` và `9e1121c`. Đợt tiếp theo đo trên mã sản phẩm `ef3c154` và bộ thử `749ce17`. Xem [phân bổ và kết quả mới](peer-parity.md), gồm cả lượt chuẩn bị trượt. Mục không có mã là điều kiện ngoài dự án. Đối chiếu phép đo Chrome theo bảng trong [kết quả](unified-peer.md#measurements), tách lượt không có đường. Giữ đóng các cổng rà soát đang dừng.

## Giao thức chung

- [x] **01 · Thống nhất giao thức giao tiếp giữa Rust host và browser** — Đạt cục bộ. `3c0d605` · Python nhận cùng tệp 524.325 B từ room v3 và RTC v1, kiểm từng mảnh, SHA và rút. Giữ hai binding khi đổi UPP.
- [x] **02 · Tự công bố năng lực của từng peer** — Đạt cục bộ. `3c0d605`, `e0bd02c` · `upp`, các cờ chỉ mục và `shardWeight` trong catalog hoặc answer tương ứng. Thương lượng lại sau khi kết nối lại.
- [x] **03 · Tự phân phối công việc theo tài nguyên được đóng góp** — Đạt cục bộ. `ef3c154` · cùng tệp, web nhận hai yêu cầu, Rust nhận một. Thay Rust bằng nguồn độc lập vẫn đạt. Phân bổ theo phiên và quyền hiện hành. Kiểm nhiều thiết bị khi được phép.
- [x] **04 · Cho phép mọi implementation tương thích tham gia cung cấp dịch vụ** — Đạt cục bộ. `0800cc3` · xuất riêng `interop/browser`. Python tìm, nhận 524.325 B qua nguồn Node + Chrome, kiểm SHA và rút khi không có app, SDK hay Rust. Đây là mã cùng dự án, xem 39.

## Khám phá và kết nối lại

- [x] **05 · Tự tìm peer qua relay** — Đạt cục bộ. `cd736bc` · `rtc-test` tìm lại Rust sau restart, Chrome 100→50 tự tìm sau khi duyệt nhóm. Giữ đối chứng Off khi đổi cấu hình.
- [x] **06 · Tự chuyển relay khi gặp sự cố** — Đạt cục bộ. `cd736bc` · `leaderless-test --approved` tải 736.000 B qua R2, `community.test` kiểm xoay vòng. Đo thêm trên relay được cho phép ngoài phòng lab.
- [x] **07 · Tự học và cập nhật danh sách điểm hẹn đáng tin cậy** — Đạt trong tập đã duyệt. `ef3c154` · sau đáp ký và kết nối thành công, ưu tiên đường đó cho một lần thử lại trong 90 giây. Qua R2 đã duyệt nhận 736.000 B khi mất R1. Không nhận URL ngoài danh sách hay vượt Off.
- [x] **08 · Phục hồi khi toàn bộ relay mặc định biến mất nhưng vẫn còn điểm hẹn khác có thể tiếp cận** — Đạt cục bộ. `cd736bc` · hai đầu không dùng mặc định, đường A mất, người mới gặp nguồn qua B đã duyệt. Không có điểm hẹn chung thì giữ trạng thái mất kết nối.
- [ ] **09 · Tự kết nối lại sau khi thiết bị ngủ hoặc đổi mạng** — Một phần. `aab96ae` · `peer-network.test` gộp sự kiện thức, tránh thay kênh khỏe và không mở khi Off. Cần suspend và đổi mạng vật lý.

## Chỉ mục và tìm kiếm

- [x] **10 · Chỉ mục phân tán và Delta Sync** — Đạt cục bộ. `b4817b1` · `index-coverage` giữ 5.400/5.400 kết quả và 100 truy vấn vắng. Kiểm lại khi thay mã hóa hoặc lease.
- [x] **11 · Tìm theo tên, tác giả, ISBN, ngôn ngữ** — Đạt cục bộ. `cd736bc` · `text-query`, `library`, `rtc-text-test`, mô phỏng 5 ngôn ngữ, ISBN và NFD. Đo độ phủ truy vấn chung ngoài giới hạn trang.
- [x] **12 · Tự cân bằng các mảnh chỉ mục theo năng lực peer** — Đạt cục bộ. `e0bd02c` · `peer-index.test` và `upp-routing.test` tính lại 64 vị trí theo trọng số. Theo dõi phân bố dưới tải thực.
- [x] **13 · Tự bổ sung mảnh chỉ mục bị thiếu** — Đạt cục bộ. `b4817b1` · `index-pages.test` và `text-query.test` thay chủ đã rời, sửa trang qua mirror. Thiếu mọi bản hợp lệ vẫn phải chờ.
- [x] **14 · Hợp nhất kết quả khi các phần mạng kết nối lại** — Đạt cục bộ. `b4817b1` · mô phỏng nối lại, giữ delta và 4.900/4.900 mục sau rút. Đo thêm với phân vùng kéo dài và máy khác.
- [ ] **15 · Kiểm chứng tìm kiếm trên hàng triệu đầu sách và nhiều mạng thực tế** — Một phần. `ca48b80` · một chỉ mục FTS5 có 2 triệu tựa, 240/240 hit p95 4,707 ms, 20 miss, một ISBN ở 20 vị trí. Đỉnh 1.218 MiB. Còn thiếu nhiều mạng thật.

## Tải và duy trì bản sao

- [x] **16 · Tải từ nhiều nguồn** — Đạt cục bộ. `cd736bc` · `swarm.test`, mô hình 3 nguồn trong `continuity`. Đo với các thiết bị độc lập.
- [x] **17 · Xác minh từng mảnh và toàn bộ tệp** — Đạt cục bộ. `cd736bc` · Python, SDK, Rust reader và Chrome xác minh mảnh và tệp. Giữ cả hai cấp kiểm khi đổi kích thước.
- [x] **18 · Phục hồi bản sao đã được đồng ý** — Đạt cục bộ. `cd736bc` · Chrome `replica-test` sửa sau khi đóng A, rút giữa chừng, cấp lại. Bản sao tab chỉ sống trong phiên.
- [x] **19 · Phát hiện sách có nguy cơ biến mất** — Đạt cục bộ. `b4817b1` · `replica-churn` phân biệt không còn nguồn, một nguồn và nhiều đường. Số đường trực tiếp chỉ là ước lượng.
- [x] **20 · Ưu tiên nhân bản sách hiếm trong phạm vi được phép** — Đạt cục bộ. `b4817b1` · 16 cặp mô phỏng, trung bình 2,375→5 bản sẵn sàng ở mốc 128 KiB. Đo thời gian chờ tệp lớn cùng độ hiếm.
- [ ] **21 · Phân bố bản sao giữa các thiết bị và nhà vận hành độc lập** — Chờ. `cd736bc` · chỉ có phiên và khóa tạm trên một máy. Cần chủ thiết bị độc lập tự nguyện và xác nhận riêng.
- [x] **22 · Tự điều chỉnh số bản sao theo nhu cầu và độ ổn định** — Đạt cục bộ. `e0bd02c` · `replicas.test` thay mục tiêu 3↔2 theo yêu cầu, tài nguyên và hai đường ổn định 5 phút. Tiếp tục giữ giới hạn và quyền từng tệp.

## Giới hạn và quyền

- [ ] **23 · Hạn chế ảnh hưởng của nhiều danh tính giả** — Một phần. `cd736bc` · giữ trần công việc chung, từng đường và từng nguồn. Chỉ kiểm tải chức năng. Chưa xác nhận chống Sybil, rà soát dừng vẫn dừng.
- [x] **24 · Đánh giá độ tin cậy dựa trên hoạt động đã xác minh** — Đạt cục bộ. `e0bd02c` · `swarm.test` ưu tiên đường vừa cấp byte sau khi kiểm tệp, không lưu danh tính. Không suy thành uy tín lâu dài hay quyền xuất bản.
- [ ] **25 · Ngăn thông tin giả làm sai lệch kết quả tìm kiếm** — Một phần. `cd736bc` · gợi ý cần đối chiếu listing trực tiếp, lọc cục bộ và xác minh byte. SHA không xác thực tác giả hoặc sự thật của metadata.
- [ ] **26 · Hoàn thiện cơ chế thu hồi và hết hạn dữ liệu** — Một phần. `ef3c154` · sau khi đổi tên cùng digest, ngừng trả gợi ý cũ của đúng nguồn, chỉ giữ cơ sở delta. Nguồn khác tiếp tục. Cần đo độ trễ khi phân vùng, lỡ stop hoặc khởi động lại.
- [ ] **27 · Kiểm định bảo mật độc lập cho bản tích hợp** — Chờ. Chưa có kiểm định độc lập cho tích hợp. Giữ nguyên các lượt rà soát đã dừng. Không giao lại hay coi test chức năng là phê duyệt.

## Hiệu năng

- [x] **28 · Giảm lưu lượng điều khiển từ 92 KiB xuống dưới 32 KiB ở p95** — Đạt theo p95 cùng bản. `749ce17` · 100→50 giảm 94.271→31.896 B, cả 46/46 trong mức. Chi phí toàn nhóm p95 375.602→386.510 B. Hỗn hợp 1.0.1 vượt ở 2/2, còn cần giảm kênh và mask thừa.
- [x] **29 · Tối ưu tìm kiếm không có kết quả xuống dưới 2 giây** — Đạt cục bộ. `cd736bc` · mô hình 100.000 ID, 20/20 miss đúng, p95 2.470→1.910 ms. Không áp kết quả này cho máy cô lập hoặc WAN.
- [ ] **30 · Giới hạn RAM, CPU, dung lượng và băng thông theo thiết bị** — Một phần. `ef3c154` · chế độ tiết kiệm giảm 32→16 trang, 2→1 lượt đồng bộ, tăng gấp đôi thời gian nghỉ và giảm cửa sổ mảnh. Chưa có giới hạn cứng cho CPU và RSS tổng trên mọi thiết bị.
- [x] **31 · Tự giảm hoạt động khi thiết bị yếu, pin thấp hoặc mạng chậm** — Đạt cục bộ. `e0bd02c` · `resources.test`, `swarm.test` và `replicas.test` giảm lượt đồng thời, chỉ mục và mục tiêu. Tín hiệu thiết bị mô phỏng. Cần đo pin vật lý.
- [ ] **32 · Kiểm chứng hoạt động qua NAT, CGNAT và mạng di động** — Chờ. `cd736bc` · chỉ có loopback. Cần cấp phép thiết bị và các mạng NAT, CGNAT, cellular.

## Liên thông

- [x] **33 · Đặc tả giao thức độc lập** — Đạt cục bộ. `3e2434c` · xuất riêng `protocol/`, tài liệu hai binding và mẫu độc lập. Theo dõi khả năng triển khai bên ngoài ở mục 39.
- [x] **34 · SDK JavaScript** — Đạt cục bộ. `cd736bc` · SDK xuất riêng đạt 14 ca, ví dụ RTC 570.000 B và rút đạt. Giữ gói trong repo.
- [x] **35 · Client Python độc lập ở mức tải trực tiếp** — Đạt cục bộ. `cd736bc` · cùng reader Python dùng hai binding và dữ liệu chung, kiểm rút. Mẫu đọc trực tiếp cần adapter Node và Chrome.
- [ ] **36 · Đặc tả đầy đủ cho định tuyến, sao lưu và chỉ mục phân tán giữa các implementation** — Một phần. `9183d6d` · đặc tả quyền, phân mảnh, bản sao, đồng bộ và điều phối. Năm vector phân bổ khớp Python và web. Nguồn riêng phục vụ trực tiếp. Chưa có triển khai ngoài dự án đồng bộ trang và sao lưu xuyên mạng.
- [x] **37 · Quy tắc nâng cấp protocol và tương thích ngược** — Đạt cục bộ. `3e2434c` · `process.md`, thương lượng phiên, quay về find/search2/search và kiểm hai bản cũ. Giữ vector cũ trong lần đổi kế tiếp.
- [x] **38 · Bộ kiểm thử để bất kỳ developer nào cũng có thể tự xác nhận tương thích** — Đạt cục bộ. `3e2434c` · `protocol/check.mjs`, Python trả kết quả, `upp-routing.test` đối chiếu web. Bộ con xác định, cần kiểm khi chạy thực tế riêng.
- [ ] **39 · Ít nhất một implementation do bên ngoài dự án phát triển** — Chờ. `cd736bc` · client viết tách mã ứng dụng nhưng cùng dự án. Chờ triển khai thực sự do bên ngoài tự viết.

## Kiểm chứng ngoài phòng lab và quy trình mở

- [ ] **40 · Chạy thử trên thiết bị vật lý thuộc nhiều mạng khác nhau** — Chờ. `528cab2` · kit cục bộ, chưa có máy được phép ở mạng khác. Chỉ làm theo kế hoạch sau phê duyệt riêng.
- [ ] **41 · Chạy liên tục 30 ngày không cần quản trị mạng tập trung** — Đang đo. `749ce17` · mô hình một giờ hoàn tất 31 mẫu. Một lượt RTC thật qua loopback bắt đầu 22/12/2026 22:57 UTC, khi lập biên bản đạt 1/721 mẫu. Đọc [nhật ký](peer-parity.md#endurance-checkpoint) để kiểm tra trạng thái. Không chứng minh hoạt động liên tục giữa hai mẫu hay vận hành độc lập.
- [ ] **42 · Kiểm chứng khi 50–90% peer rời mạng** — Một phần. `749ce17` · 46/46, 26/26, 6/6 đúng SHA khi có đường. Tính cả máy cách ly lần lượt 46/47, 26/27, 6/7. Mất 90% trượt hiển thị thụ động khi vào dồn, đạt khi lệch giờ. Cần kiểm mạng thật.
- [ ] **43 · Kiểm chứng khi nhà sáng lập ngừng toàn bộ hạ tầng của mình** — Một phần. `cd736bc` · Chrome mất nguồn ban đầu và A, không có dịch vụ nhà sáng lập, còn B. Hai cửa vào chung bus thử. Cần vận hành độc lập trên nhiều mạng.
- [ ] **44 · Đo khả năng phục hồi sau khi mạng bị chia cắt** — Một phần. `749ce17` · máy cách ly sau khi nối lại xác minh SHA trong 1.087/4.390/4.453 ms ở 50/70/90%, 4.444 ms khi vào lệch giờ ở 90%. Đo hội tụ ngoài loopback còn chờ.
- [x] **45 · Xây dựng quy trình đề xuất và phát triển tiêu chuẩn mở** — Đạt cục bộ. `3e2434c` · `protocol/process.md` mở đề xuất, bằng chứng, phản hồi, quyết định và ngừng hỗ trợ. Chưa có tổ chức tiêu chuẩn bên ngoài phê duyệt.
