# OpenRead · 45 mục nghiệm thu

[Phạm vi và cách tái hiện](unified-peer.md) · [Bộ thử và điều kiện thực địa](peer-trials.md) · [Giới hạn và kết nối lại](peer-islands.md) · [Đặc tả](../protocol/README.md)

**34 đạt trong phạm vi ghi rõ, 5 một phần, 1 đang đo, 5 chờ điều kiện.** [Bản mã nguồn v1.6.0-rc.1](1.6.0-rc.1.md) tổng hợp kết quả cục bộ của nhánh `work/unified-peer`. Chưa phê duyệt phát hành. Mỗi mục có căn cứ và bước tiếp theo. Mục đã đánh dấu không đại diện cho kiểm định an toàn hay kết quả WAN.

Mười mục cũ đã đánh dấu được đối chiếu lại gồm 5, 6, 10, 11, 16, 17, 18, 33, 34, 35. Mốc trước là `04377f0`. Các mã ngắn chỉ lần thêm thay đổi hoặc mốc đo. Bản trước `b631c6f` bổ sung chào lại khi phân vùng sau các lượt `cd736bc`, `528cab2` và `9e1121c`. Đợt tiếp theo đo trên mã sản phẩm `ef3c154` và bộ thử `749ce17`. Xem [đợt chuyển giao mới nhất](peer-handoff.md) và [mốc đối chiếu](peer-parity.md), gồm cả lượt chuẩn bị trượt. Mục không có mã là điều kiện ngoài dự án. Đối chiếu phép đo Chrome theo bảng trong [kết quả](unified-peer.md#measurements), tách lượt không có đường. Giữ đóng các cổng rà soát đang dừng.

## Điều kiện còn thiếu

- Chỉ còn thiếu thiết bị, mạng hoặc bên tham gia bên ngoài cho 09, 15, 21, 32, 39, 40. Xác nhận thực địa cho 43 và 44 cũng cần các điều kiện đó. [Bảng đối chiếu ngoại tuyến](peer-trials.md#offline-worksheet) ghi cả lượt trượt và bằng chứng thiếu. Chưa mở thử nghiệm bên ngoài.
- Mục 41 cần thời gian thực và nhật ký liên tục. Không thay đổi, đọc bổ sung hay khởi chạy lại phép đo theo giờ trong đợt này. Một máy không chứng minh vận hành phân tán độc lập.
- Mục 23 và 27 vẫn dừng. Mục 25 còn giới hạn về độ tin cậy của mô tả. Chữ ký và SHA không xác minh nội dung mô tả. Mục 30 đã kiểm hạn mức ứng dụng. Các giới hạn toàn máy phụ thuộc hệ điều hành và trình duyệt. Chưa đủ căn cứ phát hành.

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
- [ ] **09 · Tự kết nối lại sau khi thiết bị ngủ hoặc đổi mạng** — Một phần. `4b98e6b` · Chrome chuyển từ B sang C đã duyệt. Gửi sự kiện freeze, resume và change mô phỏng. Trình duyệt thực sự mất kết nối 66.002 ms. Cần kiểm ngủ và chuyển mạng trên thiết bị vật lý.

## Chỉ mục và tìm kiếm

- [x] **10 · Chỉ mục phân tán và Delta Sync** — Đạt cục bộ. `b4817b1` · `index-coverage` giữ 5.400/5.400 kết quả và 100 truy vấn vắng. Kiểm lại khi thay mã hóa hoặc lease.
- [x] **11 · Tìm theo tên, tác giả, ISBN, ngôn ngữ** — Đạt cục bộ. `cd736bc` · `text-query`, `library`, `rtc-text-test`, mô phỏng 5 ngôn ngữ, ISBN và NFD. Đo độ phủ truy vấn chung ngoài giới hạn trang.
- [x] **12 · Tự cân bằng các mảnh chỉ mục theo năng lực peer** — Đạt cục bộ. `e0bd02c` · `peer-index.test` và `upp-routing.test` tính lại 64 vị trí theo trọng số. Theo dõi phân bố dưới tải thực.
- [x] **13 · Tự bổ sung mảnh chỉ mục bị thiếu** — Đạt cục bộ. `b4817b1` · `index-pages.test` và `text-query.test` thay chủ đã rời, sửa trang qua mirror. Thiếu mọi bản hợp lệ vẫn phải chờ.
- [x] **14 · Hợp nhất kết quả khi các phần mạng kết nối lại** — Đạt cục bộ. `b4817b1` · mô phỏng nối lại, giữ delta và 4.900/4.900 mục sau rút. Đo thêm với phân vùng kéo dài và máy khác.
- [ ] **15 · Kiểm chứng tìm kiếm trên hàng triệu đầu sách và nhiều mạng thực tế** — Một phần. `ca48b80` · một chỉ mục FTS5 có 2 triệu tựa, 240/240 hit p95 4,707 ms, 20 miss, một ISBN ở 20 vị trí. Đỉnh 1.218 MiB. [Thử hai host Rust](peer-handoff.md#split-catalog-search) `6a9e2fb` · Chrome qua RTC, 20.000 tựa đồng thời, 3/3 truy vấn trước khi đồng bộ xong và 13/13 danh sách đúng ID, gồm 2 lần trượt dự kiến. Sau rút và nối lại, 220 → 110 → 219 → 218 kết quả. Còn thiếu hàng triệu tựa phân tán trên nhiều mạng thật.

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
- [ ] **25 · Ngăn thông tin giả làm sai lệch kết quả tìm kiếm** — Một phần. `ce4aee0` · ưu tiên mô tả trên máy, rồi danh mục kết nối trước, cuối cùng mới đến kết quả tìm riêng lẻ. Đã kiểm hai thứ tự nguồn, cập nhật, rút, ISBN, sắp xếp và hai ấn bản khác byte. Không ghép trường giữa các nguồn. [Cảnh báo trong chi tiết](vi.md#tìm-sách-và-quyền-riêng-tư) cho biết có khác biệt, không phân xử mô tả nào đúng.
- [x] **26 · Hoàn thiện cơ chế thu hồi và hết hạn dữ liệu** — Đạt cục bộ. `92a856b` · hai nguồn cùng digest, thông báo rút trễ loại đúng bên. Khi lỡ thông báo, còn gợi ý ở 59.999 ms và hết hạn tại 60.000 ms trên đồng hồ giả. Phiên mới chỉ thấy bên còn lại. Chrome lấy lại trang sau khi nguồn đóng, hết hạn trả rỗng. Chưa xác nhận sai lệch đồng hồ trên nhiều máy.
- [ ] **27 · Kiểm định bảo mật độc lập cho bản tích hợp** — Chờ. Chưa có kiểm định độc lập cho tích hợp. Giữ nguyên các lượt rà soát đã dừng. Không giao lại hay coi test chức năng là phê duyệt.

## Hiệu năng

- [x] **28 · Giảm lưu lượng điều khiển từ 92 KiB xuống dưới 32 KiB ở p95** — Đạt theo p95 cùng bản. `92a856b` · 100→50 giảm từ 94.271 B ban đầu qua 31.896 B xuống 31.756 B, 45/46 trong mức. Chi phí cả nhóm p95 khi có đường 325.796 B. Lần cũ hỗn hợp 1.0.1 là 57.440 B. [So sánh riêng 12→6](peer-handoff.md#mixed-startup-comparison) `deab8a2` → `627328f` · 3 lượt mỗi cấu hình. Hỗn hợp 57.339 → 42.195 B, 6/6 SHA, 5/6 còn vượt, cùng bản 31.356 → 31.412 B, 6/6 trong mức. Tổng nhóm hỗn hợp tính cả 3 lượt cô lập tăng 828.996 → 877.664 B. Còn chi phí định tuyến cũ và lưu lượng nền.
- [x] **29 · Tối ưu tìm kiếm không có kết quả xuống dưới 2 giây** — Đạt cục bộ. `cd736bc` · mô hình 100.000 ID, 20/20 miss đúng, p95 2.470→1.910 ms. Không áp kết quả này cho máy cô lập hoặc WAN.
- [ ] **30 · Giới hạn RAM, CPU, dung lượng và băng thông theo thiết bị** — Một phần. `5595a3f` · [giới hạn theo ứng dụng](peer-islands.md#application-bounds). Web giữ tối đa 8 lượt đọc và 4 lượt nhận mỗi tab, giảm còn 2 và 2 khi tiết kiệm. Rust giữ 32 mảnh, 4 luồng danh mục, nhường sau 50 mục. `b9b6d74` và `ce4aee0` · [đã đo tốc độ dùng chung](#đo-hạn-mức-tải-lên-và-mô-tả-sách). Chưa có trần tổng CPU, RSS, đĩa hoặc lưu lượng toàn thiết bị.
- [x] **31 · Tự giảm hoạt động khi thiết bị yếu, pin thấp hoặc mạng chậm** — Đạt cục bộ. `e0bd02c` · `resources.test`, `swarm.test` và `replicas.test` giảm lượt đồng thời, chỉ mục và mục tiêu. Tín hiệu thiết bị mô phỏng. Cần đo pin vật lý.
- [ ] **32 · Kiểm chứng hoạt động qua NAT, CGNAT và mạng di động** — Chờ. `cd736bc` · chỉ có loopback. Cần cấp phép thiết bị và các mạng NAT, CGNAT, cellular.

## Liên thông

- [x] **33 · Đặc tả giao thức độc lập** — Đạt cục bộ. `3e2434c` · xuất riêng `protocol/`, tài liệu hai binding và mẫu độc lập. Theo dõi khả năng triển khai bên ngoài ở mục 39.
- [x] **34 · SDK JavaScript** — Đạt cục bộ. `cd736bc` · SDK xuất riêng đạt 14 ca, ví dụ RTC 570.000 B và rút đạt. Giữ gói trong repo.
- [x] **35 · Client Python độc lập ở mức tải trực tiếp** — Đạt cục bộ. `cd736bc` · cùng reader Python dùng hai binding và dữ liệu chung, kiểm rút. Mẫu đọc trực tiếp cần adapter Node và Chrome.
- [x] **36 · Đặc tả đầy đủ cho định tuyến, sao lưu và chỉ mục phân tán giữa các implementation** — Đạt trong phạm vi đã đặc tả. `3446d39` + `92a856b` · [trang ký và chuyển bản sao](peer-handoff.md) qua Chrome và chương trình riêng cùng nhóm viết, không nhập ứng dụng hoặc SDK. Vector thêm, xóa, nhận lại đúng chữ ký, cấp riêng quyền sao chép và tải 4.000 B khớp SHA. Ví dụ một trang, một tệp. Phần do bên ngoài tự viết thuộc mục 39.
- [x] **37 · Quy tắc nâng cấp protocol và tương thích ngược** — Đạt cục bộ. `3e2434c` · `process.md`, thương lượng phiên, quay về find/search2/search và kiểm hai bản cũ. [Kiểm lại](peer-handoff.md#mixed-startup-comparison) `627328f` · phòng hỗn hợp 1.0.1 giữ 6/6 SHA, 0/3 khi cô lập. Nguồn đầu chỉ có sách khác, nối lại đường thứ hai sau 9 giây, tìm được sau 15,823 giây với láng giềng cũ, tải đúng SHA rồi thấy rút sách. Giữ vector cũ trong lần đổi kế tiếp.
- [x] **38 · Bộ kiểm thử để bất kỳ developer nào cũng có thể tự xác nhận tương thích** — Đạt cục bộ. `3e2434c` · `protocol/check.mjs`, Python trả kết quả, `upp-routing.test` đối chiếu web. Bộ con xác định, cần kiểm khi chạy thực tế riêng.
- [ ] **39 · Ít nhất một implementation do bên ngoài dự án phát triển** — Chờ. `cd736bc` · client viết tách mã ứng dụng nhưng cùng dự án. Chờ triển khai thực sự do bên ngoài tự viết.

## Kiểm chứng ngoài phòng lab và quy trình mở

- [ ] **40 · Chạy thử trên thiết bị vật lý thuộc nhiều mạng khác nhau** — Chờ. `528cab2` · kit cục bộ, chưa có máy được phép ở mạng khác. Chỉ làm theo kế hoạch sau phê duyệt riêng.
- [ ] **41 · Chạy liên tục 30 ngày không cần quản trị mạng tập trung** — Đang đo. `749ce17` · mô hình một giờ hoàn tất 31 mẫu. Một lượt RTC thật qua loopback bắt đầu 22/12/2026 22:57 UTC, khi lập biên bản đạt 1/721 mẫu. Đọc [nhật ký](peer-parity.md#endurance-checkpoint) để kiểm tra trạng thái. Không chứng minh hoạt động liên tục giữa hai mẫu hay vận hành độc lập.
- [x] **42 · Kiểm chứng khi 50–90% peer rời mạng** — Đạt cục bộ. `92a856b` · Chrome cùng máy, khi mất 50/70/90% đạt 46/46, 26/26, 6/6 có đường và 46/47, 26/27, 6/7 tính cả máy cô lập. Mốc 90% đã hiện sách thụ động cả khi vào dồn và vào lệch giờ. Một lượt mỗi cấu hình, chưa suy ra bảo đảm trên mạng thật.
- [x] **43 · Kiểm chứng khi nhà sáng lập ngừng toàn bộ hạ tầng của mình** — Đạt cục bộ. `4b98e6b` · [bốn tiến trình riêng](peer-islands.md#independent-process-trial). Nguồn đầu và A thoát trước khi mở hồ sơ mới. Qua B, tìm 791 ms, từ mở hồ sơ đến SHA 1.636 ms. D cô lập không có nguồn trong 10.019 ms. Cần người vận hành độc lập cho kết luận thực địa.
- [x] **44 · Đo khả năng phục hồi sau khi mạng bị chia cắt** — Đạt cục bộ. `4b98e6b` · ngắt 66.002 ms qua hạn 60 giây. Bên còn kết nối thấy rút sau 175 ms. Qua C, máy đọc chỉ thấy 1 nguồn sau 397 ms, tải lại đủ 660.000 B đúng SHA sau 1.022 ms. Không suy ra TTL là nguyên nhân duy nhất. Cần đo lại trên WAN.
- [x] **45 · Xây dựng quy trình đề xuất và phát triển tiêu chuẩn mở** — Đạt cục bộ. `3e2434c` · `protocol/process.md` mở đề xuất, bằng chứng, phản hồi, quyết định và ngừng hỗ trợ. Chưa có tổ chức tiêu chuẩn bên ngoài phê duyệt.

## Đo hạn mức tải lên và mô tả sách

Mốc `ce4aee0` gồm thay đổi Rust `b9b6d74`. Chỉ dùng tệp giả trên loopback. Mỗi dòng là một lượt hai bên đọc đồng thời, giới hạn 256 KiB/s và có sẵn 256 KiB lúc bắt đầu. Thời gian tối thiểu bằng số byte vượt phần có sẵn chia cho 262.144 B/s. Số đo gồm cả xác minh tệp, không phải p95.

| Bên gửi                                                    | Tổng dữ liệu sách | Sàn lý thuyết | Hoàn tất | SHA-256 |
| ---------------------------------------------------------- | ----------------: | ------------: | -------: | ------: |
| Chrome 159, hai tab cùng vùng lưu trữ, hai người đọc riêng |       1.572.864 B |      5.000 ms | 5.105 ms |     2/2 |
| Một host Rust, một người đọc HTTP và một WebRTC            |       1.048.650 B |   3.000,28 ms | 3.265 ms |     2/2 |

- [Trình duyệt](vi.md#giới-hạn) dùng lại giao dịch IndexedDB chung. Bộ đếm hiển thị đúng 1.572.864 B. [Host](../apps/host/README.md#shared-book-upload-rate) dùng một bộ đếm cho cả hai đường. Mỗi tệp Rust có hai mảnh 256 KiB và mảnh cuối 37 B. Khi bỏ cờ giới hạn, đọc và rút qua RTC vẫn đạt.
- Mặc định không hạn tốc. Khi bật, hạn mức tính lúc dành chỗ cho mảnh, gồm cả lần thử lại hoặc bị ngắt sau đó. Không tính tiêu đề gói, tín hiệu, danh mục và bộ đệm truyền. Thời gian chờ cấp hạn mức tối đa 7 giây. Rút nguồn không phải chờ hàng đợi. Mỗi tiến trình host hay vùng lưu trữ trình duyệt khác có mức riêng. Khởi động lại host sẽ có lại 256 KiB ban đầu.
- Ba ca hồi quy mô tả từng trượt trước khi sửa đã đạt. Chrome kiểm tiếng Việt ở 320 px, tiếng Anh ở cửa sổ người đọc và thay đổi nguồn ở 768 px. Với cùng byte, hai bản trên máy giữ tên riêng. Máy đọc thấy cảnh báo thay đổi khi rút nguồn. Sau đó “bien diep” không ghép tên “Biển” và tác giả “Diệp” từ hai nguồn, “bien van” tìm được mô tả còn lại. Bộ lọc, sắp xếp và làm mới nguồn đạt trên 8 bố cục.
- 306/306 ca JavaScript, 48 ca Rust đạt, bỏ qua 3 bài đo hiệu năng theo mặc định. HTML `f2a9b807…ab479` nhúng đúng một lần. Nhật ký cục bộ trong `release/openread-v1-evidence/unified-peer/owner/limits/` gồm `live-metadata.log`, `host-rate.log`, `no-rate.log`, `search.log`, `web.log`, `rust.log` và `SHA256SUMS`.

Tái hiện từ thư mục gốc trên macOS với Chrome và phụ thuộc đã lưu. Đặt `CARGO_TARGET_DIR` tới thư mục dựng riêng để không dùng lại tệp đang đo.

```sh
export CARGO_TARGET_DIR="$(mktemp -d)"
export OPENREAD_HOST="$CARGO_TARGET_DIR/debug/openread-host"
npm_config_offline=true npm run check
cargo build --manifest-path apps/host/Cargo.toml --locked --offline
sandbox-exec -f tests/fixtures/loopback.sb cargo test --workspace --manifest-path apps/host/Cargo.toml --locked --offline
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/shared-rate.mjs
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/independent.mjs --upload-budget
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/independent.mjs
sandbox-exec -f tests/fixtures/loopback.sb node tests/integration/search-test.mjs
```
