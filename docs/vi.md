# Hướng dẫn OpenRead

[Tải OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) · [English](usage.md) · [Quyền riêng tư](../SECURITY.md) · [Tài liệu phát triển](../README.md)

[Đối chiếu mã băm của tệp HTML](../CONTRIBUTING.md#verify-a-download) trước khi mở bản phát hành. Mở tệp HTML bằng Chrome trên máy tính rồi chọn **Tiếng Việt**. Sách đã lưu vẫn dùng được khi mất mạng. Dùng ứng dụng đọc sách trên máy để mở tệp.

> OpenRead tự kết nối với mạng công khai. Peer, relay Nostr và máy chủ STUN có thể thấy IP của bạn. Quyền tải một cuốn sách chưa chắc đã bao gồm quyền chia sẻ lại. [Trách nhiệm khi sử dụng](../DISCLAIMER.md)

## Tìm và lọc sách

Nhập tên sách, tác giả hoặc ISBN. Có thể gõ tiếng Việt không dấu. **Enter** chọn kết quả đầu tiên. Nút **×** xóa từ khóa và giữ bộ lọc.

Mặc định danh sách gồm cả sách chưa rõ ngày phát hành. Trên điện thoại, mở **Bộ lọc** để chọn thể loại, ngày, định dạng và trạng thái nguồn. Chọn cách sắp xếp cạnh số kết quả, bấm mũi tên để đảo chiều. **Đặt lại** xóa từ khóa và bộ lọc, đưa sách mới nhất lên đầu.

## Chỉ mục tìm kiếm

Mở **Host → Chỉ mục tìm kiếm · tab này**. Khi bật **Hỗ trợ peer tìm sách**, bạn có thể cho peer lưu tạm thông tin sách đang chia sẻ, lưu thông tin có chữ ký trong RAM hoặc trả lời tìm kiếm từ chỉ mục. Ba quyền này mặc định tắt. Chọn từng quyền rồi lưu.

Peer nhận yêu cầu thấy từ khóa hoặc mã băm. Khi bạn rút thông tin đã cho phép lưu tạm, relay thấy một mã có chữ ký. Gợi ý hết hạn sau 60 giây tính từ lúc ký. Bên nhận có thể giữ thông tin đã nhận. Các quyền này không cho phép sao chép tệp. Nếu bạn đồng ý giữ bản sao trong tab và nguồn mất kết nối, tab có thể tìm nguồn khác theo mã băm.

## Thử với hai máy

1. Chọn **Mời bạn** để gửi ứng dụng sang máy thứ hai. Tệp HTML không kèm sách riêng, lịch sử hay cài đặt của bạn. Cả hai máy cùng tham gia mạng công khai.
2. Trên máy thứ nhất, chọn **Chia sẻ**, chọn một tệp bạn có quyền chia sẻ, xác nhận rồi bấm **Bắt đầu seed**. Giữ tab này mở.
3. Trên máy thứ hai, tìm theo tên sách rồi bấm **Tải**. Để trống ô chia sẻ nếu bạn chỉ muốn tải về.

![Trình duyệt nhận từng phần từ hai peer, kiểm tra tệp EPUB rồi chia sẻ lại nếu bạn đồng ý.](flow.svg)

Rê chuột, nhấn Tab hoặc chạm vào trạng thái mạng để xem danh sách relay. Chấm xanh cho biết kết nối đang mở. Quyền đọc và ghi hiển thị theo phản hồi của relay trong lần kết nối hiện tại. Dấu gạch ngang nghĩa là chưa có xác nhận.

## Tìm sách và quyền riêng tư

Khi chia sẻ, bạn có thể đặt **Tên sách** là **Vườn cây** cho tệp `scan_001.pdf`. Người khác thấy cả hai tên và tải về đúng tệp `scan_001.pdf`. [Host Rust](../apps/host/README.md#book-titles) có thể đặt tên sách trong `openread.json`.

Điền **Tác giả** để nhóm các tệp cùng tên sách. Với bản dịch, điền thêm tên gốc. Thông tin ấn bản sẽ được công khai. Bấm vào nhóm để so sánh ấn bản, tên tệp và mã SHA-256 trước khi tải. Các tên gần giống chỉ hiện dưới dạng gợi ý.

Nếu nhiều nguồn có cùng tệp, OpenRead ưu tiên mô tả trên máy, rồi danh mục kết nối trước, cuối cùng mới đến kết quả tìm riêng lẻ. Tìm kiếm và sắp xếp dùng một mô tả duy nhất. Mở chi tiết để xem cảnh báo khi các nguồn ghi khác nhau. SHA-256 không xác nhận tác giả hay ấn bản.

Nhập tên sách, tên gốc, tác giả, ISBN, tên tệp hoặc mã SHA-256 đầy đủ. OpenRead tự tải toàn bộ danh mục từ các host web đã cấu hình. Bạn có thể tìm và lọc trên toàn bộ danh mục đã nhận. Mỗi trang hiển thị 100 nhóm sách. Chỉ khi bạn chọn tải, trình duyệt mới nhận tệp sách.

Ví dụ, gõ `kieu nguyen 2021` để tìm _Truyện Kiều_ của Nguyễn Du xuất bản năm 2021. Mỗi từ phải xuất hiện trong thông tin sách, có thể ở các trường khác nhau như tên nhà xuất bản, ngôn ngữ hoặc năm. Bạn có thể gõ không dấu. Nếu ISBN có khoảng trắng hoặc gạch nối, hãy nhập riêng ISBN. Với nguồn cũ, thử tên có dấu hoặc ít từ hơn.

Khi có nhiều người tham gia, danh sách ban đầu chỉ gồm một phần các nguồn. Nếu chưa có kết quả, bạn chọn **Tìm thêm** hoặc lượt tải bị gián đoạn, OpenRead có thể kết nối thêm. Peer mới thấy địa chỉ mạng và danh sách tệp bạn đang chia sẻ.

Nhấn **Enter** trong ô tìm kiếm để chuyển đến kết quả đầu tiên. Nhấn **Tab** để tới thao tác tiếp theo. Chọn tiêu đề bằng bàn phím không tự tải tệp.

Khi bạn ngừng gõ 350 ms, OpenRead gửi từ khóa dài 3–192 ký tự đến các host hỗ trợ tìm kiếm và peer tự nguyện trong phạm vi hai bước. Họ có thể ghi lại từ khóa. Một truy vấn từ xa trả về tối đa 50 kết quả mỗi host. Bộ lọc trên máy không có giới hạn này. Mỗi peer tự nguyện có thể trả tối đa 20 kết quả mỗi lần. Nếu chưa tìm thấy sách, nguồn có thể đang ngoại tuyến hoặc nằm ngoài phạm vi tìm kiếm.

**Host → Hỗ trợ peer tìm sách** được bật mặc định. Tab lập chỉ mục tựa sách trong bộ nhớ và nhận kết nối cho sách bạn đang seed. Tắt tùy chọn rồi lưu để xóa chỉ mục và đóng các kết nối được giới thiệu đến bạn. Việc seed từng cuốn có cài đặt riêng.

**Xem host** hiển thị tựa sách khớp trên một host khác. Kiểm tra địa chỉ trước khi lưu. Sau khi lưu, host đó có thể thấy IP và từ khóa của bạn.

Peer hỗ trợ phiên bản mới nhận một từ có ít nhất ba ký tự. **Tìm thêm** có thể lấy trang kế tiếp ngay cả khi trang đầu chưa có sách khớp đủ các từ. Host, peer cũ hoặc truy vấn chỉ gồm từ ngắn có thể nhận toàn bộ nội dung bạn nhập.

Khi bạn tìm bằng SHA-256 hoặc lượt tải bị kẹt, các máy hỗ trợ tìm kiếm ở xa hơn hai chặng có thể thấy mã tệp. Mã này có thể cho biết bạn tìm sách nào. Nếu bật hỗ trợ tìm kiếm, thẻ của bạn có thể báo cho các máy khác về những tệp bạn đang chia sẻ. Tắt hỗ trợ để ngừng gửi thông báo mới. Muốn dừng chia sẻ, hãy rút từng tệp.

## Khi tải bị gián đoạn

Đóng tab sẽ dừng seed. Chuyển ứng dụng có thể khiến trình duyệt tạm dừng truyền tệp. OpenRead tự kết nối lại khi có mạng, nhưng vẫn phải chờ nguồn có đủ các phần còn thiếu. Một số mạng chặn kết nối WebRTC trực tiếp.

Nếu tải lại cùng tab trong vòng 24 giờ kể từ lúc bắt đầu và trình duyệt còn giữ dữ liệu tạm, OpenRead kiểm tra lại từng phần rồi chỉ tải những phần thiếu hoặc hỏng. Mở tab mới có thể khiến bạn phải tải từ đầu.

Nếu trình duyệt chặn lưu tệp, bấm **Tải** lần nữa. Để ngừng chia sẻ, chọn tên sách rồi bấm **Dừng seed** trong từng tab. Người đã tải sách vẫn giữ bản của họ.

## Kiểm tra tệp

Hãy quét tệp trước khi mở. Mã SHA-256 khớp chỉ xác nhận bạn nhận đúng dữ liệu mà nguồn công bố. Tệp vẫn có thể chứa mã độc. [Bộ kiểm tra](../SECURITY.md#file-screening) cũng có thể chặn nhầm một số tệp PDF và sách mã hóa.

## Giới hạn

- Mỗi tệp tối đa 250 MiB. Với tệp trên 20 MiB, cả hai máy cần v0.13 trở lên. Sách scan lớn có thể vượt bộ nhớ của điện thoại hoặc iPad.
- Mỗi tab tải một cuốn và seed tối đa 50 cuốn cùng lúc. Số kết nối tùy tài nguyên thiết bị và mạng. Nếu chưa tìm thấy, các đợt tìm kiếm tiếp theo có thể gửi từ khóa tới mọi peer tự nguyện.
- Mỗi trang hiển thị tối đa 100 kết quả. Xem [định dạng hỗ trợ](usage.md#library-and-limits).

Trong **Host → Giới hạn đóng góp**, bật **Áp dụng các giới hạn này** để giới hạn tốc độ và dung lượng tải lên mỗi ngày UTC. Các tab dùng chung kho lưu trữ chia nhau một hạn mức cho mọi người đọc. Mỗi lần có thể gửi ngay tối đa 256 KiB nếu đủ hạn mức. Lượt gửi bị ngắt vẫn có thể bị tính. [Host Rust](../apps/host/README.md#shared-book-upload-rate) dùng hạn mức riêng cho cả HTTP và WebRTC. Ví dụ, thêm `--upload-kib 256` để giới hạn ở 256 KiB/s. Mặc định cả hai đều tắt giới hạn tốc độ. Hạn mức chỉ tính dữ liệu mảnh sách.

## Chạy host riêng

[Bản Linux và macOS](https://github.com/GarfDev/OpenRead/releases/latest) có thể chia sẻ sách khi bạn đóng tab. [Đối chiếu mã băm với `SHA256SUMS` trước khi giải nén](../apps/host/README.md#install). Các gói chưa có chữ ký số. Chạy hai lệnh sau trong thư mục vừa giải nén.

```sh
mkdir -p "$HOME/OpenRead-books"
./openread-host --share "$HOME/OpenRead-books"
```

Chỉ đặt sách bạn có quyền phân phối vào thư mục này. Xem [danh mục trên máy](http://127.0.0.1:7331/). Mặc định, host quét thư mục mỗi 30 giây, không giới hạn số cuốn hay số nguồn được lập chỉ mục. Host tự tìm thư viện qua Nostr. Relay và các nguồn được kết nối có thể thấy IP của bạn. Chỉ khi đặt `--public-origin` thì host mới công bố địa chỉ. Dùng `--no-discovery` để tắt Nostr. Nếu cần một đường dẫn cố định, xem [cách cấu hình HTTPS](../apps/host/README.md#share-over-the-internet).

### Tự tìm host Rust

Dùng HTML và Rust từ bản v0.16.0 trở lên. Chỉ chọn thư mục dành riêng cho sách được phép phân phối.

```sh
./openread-host --share ./public-books --p2p
```

Bất kỳ peer nào kết nối được đều có thể tìm và tải các tệp đã lập chỉ mục, kể cả tệp thêm sau này. Trên Chrome, bật **Host → Tìm host WebRTC công khai** để tự nhận danh mục khi cả hai bên dùng v0.16.1 trở lên. Với host v0.16.0 hoặc khi hết ngân sách 32 MiB dùng chung cho các danh mục WebRTC, nhập ít nhất ba ký tự để tìm hoặc thêm địa chỉ HTTPS của host để duyệt toàn bộ kho. Dòng **Rust · WebRTC** báo đã kết nối. Mã nguồn bên dưới tên sách giúp đối chiếu với danh sách host. Không cần nhập IP hoặc mở trình duyệt trên máy chạy Rust. Hai bên cần ít nhất một relay chung. Nếu mạng chặn kết nối trực tiếp, có thể thử relay TURN trong trình duyệt. Dừng bằng Ctrl-C.

## Bản sao trong phiên

Bấm tên sách do trình duyệt kết nối trực tiếp chia sẻ. Kiểm tra tên tệp, dung lượng và mã SHA-256 rồi xác nhận quyền tải và phân phối lại từng tệp. Chọn **Chia sẻ trong tab này** để tab xác minh và chia sẻ công khai. Mục tiêu là ba bản tính cả nguồn gốc. Khi đã có đủ ba bản, tab giữ chỗ dự phòng. Khi còn một nguồn, tab chờ khoảng 1–2 giây rồi kiểm tra lại. Khi còn hai, tab chờ 3–5 giây. Trong hàng đợi đã duyệt, tệp ít nguồn trực tiếp hơn được ưu tiên. Nếu sao chép thất bại, tab chờ một lúc rồi thử nguồn khác. Khi mọi nguồn đều lỗi, tab chờ nguồn mới. Lượt tải của bạn luôn được ưu tiên. Thu hồi quyền để dừng việc này. Số bản dựa trên thông báo của peer, không chứng minh có ba thiết bị độc lập.

Vào **Host** để xem hạn mức 64 MiB, thu hồi từng bản hoặc **Thu hồi mọi bản sao**. Thu hồi có hiệu lực ngay. Rời trang cũng xóa bản sao và quyền đã chọn trong tab. Tệp không tự lưu vào thư viện cá nhân hay thư mục tải xuống. Người khác có thể đã giữ một bản. Tệp vượt qua kiểm tra vẫn có thể chứa mã độc.

## Relay TURN tùy chọn

Mở **Host → Relay TURN tùy chọn**, nhập địa chỉ dịch vụ tin cậy như `turns:relay.example.org:5349`, tên đăng nhập và mật khẩu tạm thời. Chọn **Bật TURN** để áp dụng ngay cho kết nối mới trong tab. Tắt TURN vẫn giữ các lượt tải đang chạy. Đóng trang để kết thúc các kết nối và xóa cấu hình. Dịch vụ có thể thấy IP và tính phí cả khi kết nối trực tiếp thành công.

Từ v0.20, để đọc danh mục Rust từ tệp HTML hoặc từ trang khác, người vận hành cần chủ động bật `--public-http`. Khi dùng mặc định, hãy mở giao diện tại địa chỉ của host.

## Tham gia khi các relay mặc định không hoạt động

Để dùng bản HTML đã nhận mà không thử relay mặc định, hãy mở ngay địa chỉ tệp có đuôi `#invite`, ví dụ `file:///duong-dan/OpenRead.html#invite`. Nhận địa chỉ WSS riêng từ người bạn tin tưởng. Đối chiếu toàn bộ địa chỉ trước khi xác nhận. Relay có thể thấy IP, nguồn trang và thời điểm bạn kết nối. Tránh địa chỉ có thông tin đăng nhập hay mã bí mật.

- Chọn **Dùng relay** để tải lại trang. Hãy lưu tệp trước. Nếu không chọn **Ghi nhớ relay này**, lần tải lại thủ công tiếp theo sẽ dùng mặc định. Có thể duyệt tối đa ba địa chỉ WSS riêng, cách nhau bằng dấu phẩy. Khi mất kết nối, ứng dụng thử các địa chỉ còn lại trong nhóm đã duyệt. Nếu cả nhóm mất kết nối, hãy chọn địa chỉ tin cậy khác mà bên giữ sách cũng dùng. Bản cũ có thể chỉ nhận một địa chỉ.
- So sánh các ấn bản. **Tìm thêm** sẽ gửi từ khóa cho các nguồn khác. Nếu nguồn biến mất, hãy giữ truy vấn và chọn **Thử lại** khi có nguồn đúng tệp. Tải đang chạy có thể tiếp tục khi relay ngắt. Kết nối mới cần có nơi gặp nhau và nguồn giữ sách còn trực tuyến. NAT hoặc tường lửa vẫn có thể chặn kết nối.
- **Quên relay và tắt tìm peer** dừng truyền tệp, tự tìm peer và tự kiểm tra danh mục web, kể cả sau khi tải lại. Tắt riêng tìm host Rust hoặc hỗ trợ tìm kiếm vẫn giữ kết nối cộng đồng. Khi dùng relay riêng, danh mục web cũng tạm dừng. Kiểm tra lại những tệp đã đồng ý chia sẻ vì chúng có thể được chia sẻ lại khi kết nối.

Bản sao trong tab mất khi đóng trang. Host Rust chỉ giữ bản sao trên đĩa khi người quản trị [cấp quyền cho từng tệp](../apps/host/README.md#durable-file-copies). Con số ba nguồn trực tuyến không chứng minh có ba bản sao bền trên ba máy độc lập.
