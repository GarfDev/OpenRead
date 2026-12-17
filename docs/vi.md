# OpenRead · Hướng dẫn nhanh

[README tiếng Anh](../README.md) · [Tải ứng dụng](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) · [Quyền riêng tư](../SECURITY.md)

OpenRead giúp bạn tìm và tải sách trực tiếp từ người đang chia sẻ. Bạn tự chọn sách muốn seed. Ứng dụng tải tệp gốc để bạn mở bằng phần mềm mình thích.

![Hai người gửi các phần của một cuốn sách. Trình duyệt kiểm tra từng phần, tải tệp và có thể chia sẻ lại nếu bạn đồng ý.](flow.svg)

> **Trách nhiệm khi sử dụng**
>
> Bạn chịu trách nhiệm về mọi thao tác khi dùng OpenRead, bao gồm tải, mở, lưu, chia sẻ, seed và vận hành host. Hãy kiểm tra quyền tải và quyền phân phối riêng cho từng sách. Mạng công khai có thể làm lộ IP. Hãy quét tệp trước khi mở. OpenRead được cung cấp nguyên trạng, không có bảo hành. Xem [tuyên bố miễn trừ trách nhiệm](../DISCLAIMER.md).

## Thử với hai máy

1. Tải [OpenRead.html](https://github.com/GarfDev/OpenRead/releases/latest/download/OpenRead.html) từ GitHub Releases rồi mở tệp đã tải xuống bằng Chrome trên máy tính. Chọn **Tiếng Việt** ở góc trên bên phải.
2. Chọn **Mời bạn** để gửi một bản ứng dụng sạch cho máy thứ hai. Ứng dụng tự kết nối khi mở. Hai máy cùng tham gia mạng công cộng.
3. Ở máy thứ nhất, chọn **Góp sách cho cộng đồng → Dùng tuyển tập 3 truyện mẫu**, xác nhận quyền chia sẻ và bắt đầu seed.
4. Ở máy thứ hai, tìm **Ba truyện ngắn** rồi bấm **Tải**. Để trống ô chia sẻ nếu chỉ muốn tải về.

Tên tuyển tập theo ngôn ngữ của máy góp sách. Nếu máy đó dùng tiếng Anh, tìm **Three Short Stories**.

## Chạy host riêng bằng Rust

Tải [bản Linux hoặc macOS](https://github.com/GarfDev/OpenRead/releases/latest) đúng kiến trúc máy, giải nén rồi chạy hai lệnh sau trong thư mục vừa giải nén.

```sh
mkdir -p "$HOME/OpenRead-books"
./openread-host --share "$HOME/OpenRead-books"
```

Chỉ đặt sách bạn có quyền phân phối vào thư mục này. Vào [trang cục bộ](http://127.0.0.1:7331/) để xem danh mục. Tiến trình Rust vẫn cấp sách khi bạn đóng tab. Để chia sẻ qua Internet, cần một địa chỉ HTTPS chuyển tiếp tới host. Người nhận mở trực tiếp địa chỉ này hoặc thêm vào mục **Host** trên bản HTML. Host không tự quảng bá qua Nostr. Xem [hướng dẫn vận hành](../host/README.md).

## Dung lượng và số sách

Từ v0.13, mỗi tệp tối đa **250 MiB**. Cả hai bên cần cập nhật để truyền tệp trên 20 MiB. Mỗi tab trình duyệt seed tối đa 50 cuốn cùng lúc. Rust không đặt trần số cuốn và chỉ mở tệp khi cần đọc. Thư viện lớn vẫn cần đủ bộ nhớ để giữ thông tin sách và mã kiểm tra.

Bảng hiển thị 100 kết quả mỗi trang. Dùng **Trang trước** và **Trang sau** để duyệt kết quả đã nạp. Bấm **Xem thêm từ…** để duyệt thêm một trang. Khi bạn ngừng gõ 350 ms, ứng dụng tự gửi từ khóa dài 3–192 ký tự đến host hỗ trợ tìm kiếm và peer tự nguyện trong tối đa hai bước. Họ có thể ghi lại từ khóa. Mỗi host trả về tối đa 50 kết quả từ toàn bộ chỉ mục. Các peer tự nguyện bổ sung tối đa 20 kết quả. Bạn có thể dán mã SHA-256 đầy đủ để tìm đúng tệp.

Muốn giúp người khác tìm kiếm, mở **Hosts**, bật **Giúp peer khác tìm kiếm trong phiên này** rồi lưu. Tùy chọn này cho phép chuyển tiếp truy vấn và kết nối trực tiếp với người cần cuốn bạn đang seed. Peer trung gian biết từ khóa và mã kết nối, không truyền nội dung sách. Tắt tùy chọn để đóng các kết nối được giới thiệu đến bạn.

Tệp lớn có thể vượt quá bộ nhớ của tab trên điện thoại hoặc iPad.

## Kiểm tra tệp

OpenRead chỉ lưu bản hoàn chỉnh và bắt đầu seed sau khi kiểm tra toàn bộ tệp. Bản web không có cơ sở dữ liệu virus. Hãy quét tệp trước khi mở. Một số sách hợp lệ có thể bị chặn, gồm CBR, KFX, một số PDF và sách có mã hóa hoặc script. Người vận hành host có thể bật thêm [ClamAV](../host/README.md#clamav).

## Khi đang tải

- Nếu mất mạng, OpenRead tự kết nối lại và chờ nguồn có phần còn thiếu.
- Nếu trình duyệt tải lại cùng tab và dữ liệu tạm vẫn còn, OpenRead kiểm tra lại từng phần rồi tiếp tục. Lượt tải phải bắt đầu trong vòng 24 giờ. Đóng hẳn tab hoặc xóa dữ liệu có thể làm mất tiến độ.
- Khi hệ điều hành đóng băng tab, việc tải và seed tạm dừng. Chưa kiểm chứng trên iPad thật.
- Để ngừng chia sẻ, bấm tên sách rồi chọn **Dừng seed**. Bản người khác đã nhận vẫn còn trên máy họ.

Ứng dụng tự liên hệ relay Nostr và máy chủ STUN để tìm peer. Các dịch vụ này và peer có thể thấy IP của bạn. Chỉ chia sẻ sách bạn có quyền phân phối. Xem [giới hạn](usage.md#library-and-limits) và [cách kiểm thử](../CONTRIBUTING.md).
