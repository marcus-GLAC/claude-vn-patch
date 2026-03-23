# claude-vn-patch

Fix lỗi nhập tiếng Việt bằng IME (Unikey/OpenKey) trong Claude Code CLI trên macOS.

## Vấn đề

Khi gõ tiếng Việt bằng Unikey hoặc OpenKey, IME gửi chuỗi gồm ký tự backspace để xóa chữ cũ rồi chèn chữ mới. Claude Code xử lý backspace nhưng bỏ qua phần ký tự còn lại, khiến chữ bị mất.

Ví dụ: gõ `viet` → IME gửi `⌫⌫⌫⌫việt` → Claude Code chỉ xóa 4 ký tự, không chèn `việt`.

Tool này vá trực tiếp vào handler nhập liệu để xử lý từng ký tự một — backspace xóa, còn lại chèn vào.

## Yêu cầu

- macOS
- [Bun](https://bun.sh) — runtime để chạy tool
- Claude Code đã được cài qua npm hoặc Homebrew

## Cài đặt

```bash
git clone https://github.com/your-username/claude-vn-patch
cd claude-vn-patch
```

Hoặc dùng trực tiếp không cần clone:

```bash
bunx claude-vn-patch patch
```

## Sử dụng

### Patch (áp dụng bản vá)

```bash
bun run index.ts patch
```

Tool sẽ:
1. Tìm file Claude Code CLI trên máy
2. Hiển thị thay đổi sẽ được thực hiện
3. Hỏi xác nhận trước khi vá
4. Tạo file backup tự động
5. Áp dụng bản vá
6. Re-sign binary (với Homebrew)
7. Xóa quarantine attribute của macOS

### Kiểm tra trạng thái

```bash
bun run index.ts check
```

Kiểm tra xem bản vá đã được áp dụng chưa. Nên chạy sau mỗi lần Claude Code cập nhật.

### Xem thông tin chi tiết

```bash
bun run index.ts status
```

Hiển thị: đường dẫn CLI, version, trạng thái patch, danh sách backup.

### Khôi phục bản gốc

```bash
bun run index.ts restore
```

Khôi phục file từ backup. Nếu có nhiều backup, tool sẽ cho chọn.

### Trợ giúp

```bash
bun run index.ts help
```

## Hỗ trợ

| Loại cài đặt | File được vá |
|---|---|
| npm (`npm install -g`) | `cli.js` |
| Homebrew (`brew install`) | Binary compiled |

## Xử lý lỗi thường gặp

### macOS chặn binary sau khi patch

```
"claude" chưa được mở — Apple không thể xác minh...
```

Tool đã tự động xử lý lỗi này kể từ phiên bản 1.0. Nếu vẫn gặp, chạy thủ công:

```bash
sudo xattr -dr com.apple.quarantine /opt/homebrew/Caskroom/claude-code/<version>/claude
```

### Pattern không tìm thấy sau khi Claude Code cập nhật

```
✗ Bug pattern not found.
```

Claude Code có thể đã thay đổi code nội bộ. Kiểm tra phiên bản mới hơn của tool hoặc mở issue.

### Lỗi quyền truy cập

Với Homebrew binary, cần `sudo` để ghi đè:

```bash
sudo bun run index.ts patch
```

## Lưu ý

- Mỗi lần Claude Code tự cập nhật, bản vá có thể bị ghi đè. Chạy `check` để kiểm tra.
- Backup được lưu cùng thư mục với file gốc, có thể xóa thủ công sau khi xác nhận hoạt động tốt.
