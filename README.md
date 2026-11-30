# Tallycast: v0.4

_Tên cũ: StatCast, LiveChart Studio._

Chart realtime cho livestream: nhập số → gợi ý chart → TAKE lên vMix (L3 / Popup / Bug) theo KV.

## Chạy

Trên Windows: bấm đúp **`Start-Tallycast.cmd`** (lần đầu tự cài thư viện, tự mở bảng điều khiển). Hoặc:

```bash
npm install
npm start
```

- Bảng điều khiển: http://localhost:4000/panel/ (máy khác trong LAN dùng IP in ra ở terminal)
- Link cho vMix: bấm **🔗 Link Output** trong bảng điều khiển → Copy → vMix **Add Input → Web Browser**, 1920×1080.

### Bản portable (máy không cài Node.js)

```bash
node scripts/build-portable.mjs            # bản sạch: dữ liệu mẫu
node scripts/build-portable.mjs --ffmpeg   # kèm ffmpeg.exe + ffprobe.exe (~450 MB, để xử lý video .mov)
node scripts/build-portable.mjs --data     # kèm data/ hiện tại (CÓ token FF API trong db.json)
```

Ra `../dist/Tallycast-portable-<version>/` và file `.zip`, gồm `runtime/node.exe` và `Tallycast.cmd`. Giải nén rồi bấm đúp `Tallycast.cmd`. Nếu cổng đang bị dùng thì chỉ mở panel. Nếu thư mục `tools/` có `ffmpeg.exe`, server sẽ tự dùng.

## Character: nhân vật thông báo (📣 Character)

Nhân vật chạy vào một góc màn hình, nói một câu ngắn trong bóng thoại rồi rời đi. Nhân vật có output riêng nên chạy được đè lên L3, Bug và Popup.

1. **Tạo nhân vật**: tải video nhân vật có nền trong suốt vào 🖼 Assets (WebM VP9 alpha, hoặc .mov ProRes 4444). Video gồm 3 đoạn: chạy vào, dừng tạo dáng, đứng yên. Sau đó mở 📣 Character và bấm **+ Tạo**. App dùng ffmpeg để:
   - cắt sát nhân vật, xuất bản nhẹ có keyframe đúng điểm cue;
   - tìm lúc nhân vật đứng lại (bóng thoại hiện ra);
   - chọn đoạn đứng yên để lặp, sao cho chỗ nối giống khung cuối nhất;
   - nhận ra nhân vật chạy vào từ mép nào.

   Các mốc thời gian chỉnh tay được ngay trong cửa sổ.
2. **Output**: 🔗 Link Output → **CHARACTER** (`/render/mascot.html`). Trong vMix, thêm input Web Browser 1920×1080 và đặt nó trên một Overlay riêng.
3. **Phát**: gõ câu rồi bấm ▶ PHÁT (Ctrl+Enter), hoặc lưu thành câu soạn sẵn để bấm bằng **Alt+1…9**. Câu bấm sau sẽ xếp hàng chờ. "Bỏ qua" cho nhân vật rời đi ngay, "Dừng" thì xoá luôn hàng đợi.
4. **Câu có số liệu**: chọn một graphic, rồi trong câu gõ:
   - `{1}`: tên ở dòng 1;
   - `{1.v}`: số chính của dòng 1;
   - `{2.3}`: cột 3 của dòng 2;
   - `{title}`: tiêu đề graphic.

   Thứ tự dòng giống như đang hiện trên sóng (bar race thì theo mốc cuối). Số được lấy đúng lúc câu lên hình.
5. **Stream Deck**: `GET /api/mascot?id=<id câu>`, `GET /api/mascot?text=...`, `GET /api/mascot/stop` (đều có sẵn trong Link Output).

Mặc định (góc, kiểu rời đi, cỡ, thời gian giữ, màu viền, nhãn nhỏ) nằm ở cột phải của cửa sổ. Trang `/render/mascot.html?ui=1` là phòng thử, không lên sóng.

## Clash Squad (FF Stats API)

Nguồn FF Stats API có công tắc **Battle Royale / Clash Squad**. Chế độ CS: BXH đội (Thắng, Thua, Hiệu số, Round, Hạ gục, Sát thương), Top tuyển thủ (Hạ gục, Chết, K/D, Sát thương, Knock, Cứu, Headshot %), Tỷ số trận (trận mới nhất tự động hoặc chọn trận, 2 dòng sẵn cho chart Đối đầu), Tuyển thủ trong trận. Đồng bộ đội + tuyển thủ CS trong 👥 Đội → FF Stats API.

Cần server thống kê có endpoint `/api/v1/esports/clash/*`.

## Có gì mới trong v0.6

| Phần | Nội dung |
|---|---|
| Tuyển thủ (👥 Đội → Tuyển thủ) | Mỗi tuyển thủ thuộc một đội, có IGN, UID, vai trò, bí danh, ảnh (asset hoặc ảnh từ API). Tên trên sóng dạng **ĐỘI.tên** (vd. `HCM.Dragon`). Nhãn dữ liệu dạng này hoặc trùng UID tự lấy ảnh tuyển thủ + màu/logo đội; đội chưa đăng ký tuyển thủ vẫn nhận theo tiền tố |
| Nhập tuyển thủ | Dán từ Excel: `HCM.Dragon ⇥ UID ⇥ Vai trò` hoặc `HCM ⇥ Dragon ⇥ UID ⇥ Vai trò` |
| FF Stats API | Kết nối server thống kê esports `/api/v1/esports/*` (token Bearer, chỉ lưu ở server). Kiểm tra kết nối, chọn giải/vòng, **đồng bộ đội + tuyển thủ** (không xoá, không đổi màu đội). Nguồn dữ liệu graphic "FF Stats API": top tuyển thủ theo Hạ gục/Sát thương/Rating…, nhiều cột, nhãn ĐỘI.tên |
| Hiển thị tuyển thủ | Mỗi graphic chọn tên "ĐỘI.tên" hoặc "Chỉ tên", ảnh tuyển thủ hoặc logo đội |
| Import KV / overlay | Tải ảnh KV lên, app phân tích bảng màu (nền, chính, phụ, chữ, 8 màu chuỗi) để áp vào KV, tuỳ chọn dùng ảnh làm nền khung. Có nút lấy màu từ ảnh nền đang dùng |
| Gợi ý màu đội theo KV | Tạo màu đội khác nhau rõ, tương phản ≥ 3:1 với nền chủ đạo của KV, xem trước trước khi áp dụng |

## Có gì mới trong v0.5

| Phần | Nội dung |
|---|---|
| Danh bạ đội (👥 Đội) | Mỗi đội: tên đầy đủ, viết tắt, bí danh, màu, logo, nhân vật. Nhãn dữ liệu trùng tên/viết tắt/bí danh thì mọi chart tự dùng logo, màu và nhân vật của đội |
| Nhập nhanh | Tạo đội từ logo trong Thư viện (lấy màu tự động từ logo), dán danh sách từ Excel (Tên ⇥ Viết tắt ⇥ Màu ⇥ Bí danh), nút lấy màu từ logo |
| Tên hiển thị | Mỗi graphic chọn hiện tên như dữ liệu, tên viết tắt hoặc tên đầy đủ |
| Cảnh báo màu | Báo khi 2 đội trong cùng graphic có màu gần giống nhau |

## Có gì mới trong v0.4

| Phần | Nội dung |
|---|---|
| Thư viện Assets (🖼) | Kéo thả ảnh (PNG/WebP/SVG/JPG) và video (WebM/MP4). Mỗi asset có Tên + Bí danh để mapping, loại Logo đội / Ảnh tuyển thủ / Video / Khác. File lưu ở `data/assets/library` |
| Mapping ảnh | Nhãn trong dữ liệu trùng Tên/Bí danh asset (không phân biệt hoa thường, dấu, khoảng trắng) thì tự gắn ảnh. Cột "Ảnh" trong bảng để chọn tay hoặc tắt ảnh cho từng dòng |
| Ảnh trong chart | Mọi chart có ảnh theo mục: Bar / Bar race (cạnh nhãn), Bảng xếp hạng (sau thứ hạng), Donut và Radar (biểu tượng chú thích), Đối đầu (logo cạnh tên đội hoặc 2 đầu thanh), Đồng hồ (giữa), Số lớn (bên trái). Video dùng ảnh đại diện tự chụp bằng ffmpeg |
| Ảnh / nhân vật trang trí | Chọn ảnh hoặc video cho bên trái / phải của **mọi** chart, chỉnh cỡ, vị trí dọc, lệch ngang, lật ảnh phải. Chart tự thu hẹp để chừa chỗ |
| Nền ảnh/video | Ảnh nền tách thành lớp riêng, có **độ đậm riêng** (độc lập với nền màu KV). Chọn **video nền** lặp từ Assets |
| Video .mov | Trình duyệt và vMix Browser không phát được ProRes .mov. Nếu máy có ffmpeg (PATH hoặc biến `FFMPEG`), app tự chuyển sang WebM VP9 giữ nền trong suốt. Không có ffmpeg thì app báo lỗi và hướng dẫn |

## Có gì mới trong v0.3

| Phần | Nội dung |
|---|---|
| Đối đầu nhiều chỉ số | 2 đội × nhiều chỉ số. 3 kiểu: **Thanh đôi** (mọc từ giữa ra), **Thanh tỷ lệ** (1 thanh chia theo tỷ lệ, số nằm trong thanh), **Chỉ số lớn** (gọn, hợp Bug). "Tự động" chọn kiểu theo kích thước khung. Màu riêng cho 2 đội, rút gọn số lớn (18,5K). Nhập kiểu nào cũng được: 2 dòng đội × N cột chỉ số, hoặc N dòng chỉ số × 2 cột đội |
| Độ dễ đọc | Trong KV: **Nền hàng** (lớp lót mờ sau chữ/thanh) và **Đổ bóng chữ**, mặc định tự bật khi có ảnh nền. Tiêu đề dài tự co chữ thay vì bị cắt "…" |
| Bố cục theo KV | Mỗi KV có vị trí, kích thước, cỡ chữ riêng cho L3 / Popup / Bug. Kéo thả khung và kéo góc trong ô xem trước (tự hít mép safe zone, giữa màn hình), hoặc nhập X/Y/Rộng/Cao, nút căn nhanh 7 vị trí |
| Ảnh nền PNG | Upload khung do designer làm, khung tự lấy đúng kích thước ảnh. Kéo giãn / phủ kín / vừa khung, ẩn nền màu KV, lề nội dung 4 cạnh, ẩn dòng tiêu đề |
| Thêm cột | Nút "+" ngay trên tiêu đề bảng, cạnh nút "+ Cột" |
| Sửa lỗi | Thêm KV không còn ra 2 dòng. Trang output không còn bị kẹt khi animation bị trình duyệt tạm dừng |

## Có gì trong v0.2 (Phase 2)

| Phần | Nội dung |
|---|---|
| Chart mới | **Đồng hồ (Gauge)**, **Radar** (mỗi trục một thang đo), **Bar race** (mỗi cột là một mốc, tự chạy, chỉnh giây/mốc, lặp lại) |
| Dữ liệu nhiều cột | Bảng nhập liệu có tiêu đề cột, + Cột / xoá cột. Dán từ Excel tự nhận dòng tiêu đề. Sheets/CSV lấy mọi cột số bên phải cột giá trị. API: `valueKey` nhận nhiều trường `kills,assists` |
| Webhook | Tab **Webhook**: hệ thống khác `POST /api/data/<id hoặc tên>` với JSON (`{"rows":[...]}`, `{"value":123}`, `{"A":1}`) hoặc CSV. Dữ liệu hỏng bị từ chối, không ghi đè |
| Rundown | Kéo thả sắp thứ tự, số thứ tự, mục tiếp theo viền đứt. **TAKE TIẾP THEO (F4)** |
| Nhập liệu tách vai trò | `/panel/?role=data`: chỉ sửa số liệu, không có TAKE/OUT/vMix. Link có trong **Link Output** |
| Nhật ký hoạt động | Ghi TAKE/UPDATE/OUT, webhook, lỗi nguồn, vMix, kèm nguồn thao tác (panel/streamdeck/webhook). Lưu ở `data/activity.log` |
| Stream Deck / Companion | GET: `/api/take?id=`, `/api/update?id=`, `/api/out?mode=all` (hoặc `l3`, `popup`, `bug`), `/api/next`. Danh sách link sẵn trong **Link Output** |
| Launcher | `Start-Tallycast.cmd` kiểm tra Node, tự `npm install` lần đầu, mở trình duyệt |

## Có gì từ v0.1

| Phần | Nội dung |
|---|---|
| Bảng điều khiển | 3 cột: danh sách graphic, chỉnh sửa theo 4 bước, xem trước + TAKE/UPDATE/OUT. Tự lưu. Hotkey F1/F2/F3 |
| Thanh On-Air | Trạng thái L3/Popup/Bug, nút OUT nhanh, chấm xanh khi vMix đã mở link output |
| Link Output | Link theo từng IP LAN + localhost, nút Copy/Mở, hướng dẫn thêm vào vMix |
| Chart | Số lớn, Bar ngang, Donut, Đường, Đối đầu, Bảng xếp hạng (sắp xếp lại có animation) |
| Gợi ý chart | Theo dạng dữ liệu và giới hạn của kiểu hiển thị (`public/shared/resolve.js`) |
| Nguồn dữ liệu | Nhập tay (dán từ Excel), Google Sheets (link chia sẻ), API JSON, file CSV (tự nhận `;` hoặc `,`, số kiểu VN) |
| KV & Font | Nhiều KV, màu, độ đậm nền, bo góc, viết hoa, logo, **import font .ttf/.otf/.woff/.woff2**. Sửa KV áp dụng ngay cho graphic đang On-Air |
| Font có sẵn | Be Vietnam Pro, Montserrat, Roboto Condensed (đủ dấu tiếng Việt, chạy offline) |
| vMix | Kiểm tra kết nối, tự map input, tuỳ chọn tự bật/tắt overlay khi TAKE/OUT |
| API ngoài | `POST /api/program {"action":"take","graphicId":"..."}` / `{"action":"out","mode":"l3"}` cho Stream Deck/Companion |

## Dữ liệu

- `data/db.json`: graphics, KV, font đã import, cài đặt. Sao lưu bằng cách copy thư mục `data/`.
- `data/assets/fonts`, `data/assets/logos`: file đã upload.

## Khác với kế hoạch ban đầu

- Panel viết bằng HTML/JS thuần (ES module), không dùng React/Vite: không cần bước build, copy thư mục là chạy được trên máy show.
- Lưu trữ bằng JSON thay vì SQLite: không cần module native. Có thể chuyển sang SQLite khi số lượng preset lớn.

## Giới hạn hiện tại

- Chế độ nhập liệu chỉ ẩn nút trên giao diện, server chưa kiểm tra quyền. Ai vào được mạng LAN đều gọi được API. Chỉ dùng trong mạng nội bộ của show.
- Chưa đóng gói thành file .exe (Electron): hiện cần cài Node.js trên máy chạy.

## Chưa làm (Phase 3)

Đóng gói Electron .exe · Xuất NDI · Khoá API bằng mã truy cập · LLM gợi ý chart + caption · Dữ liệu từ chat/vote khán giả · Hỗ trợ OBS/CasparCG.

## Bảo mật và dữ liệu

- Toàn bộ dữ liệu của bạn (graphic, đội, tuyển thủ, KV, ảnh/video, **token API**) nằm trong thư mục `data/`. Thư mục này **không** nằm trong repo (`.gitignore`). Không gửi `data/` hay bản build `--data` cho người khác.
- Token FF Stats API chỉ lưu ở server, không bao giờ trả về trình duyệt, và chỉ được gửi tới đúng địa chỉ API đã nhập cùng token. Đổi địa chỉ API thì phải nhập lại token.
- Nguồn CSV chỉ đọc file `.csv` / `.tsv` / `.txt` và không đọc được file trong thư mục `data/`.
- Server mở trên mạng LAN (để vMix/OBS ở máy khác lấy được output) và **chưa có đăng nhập**: ai vào được cùng mạng đều mở được panel. Chỉ chạy trong mạng tin cậy, khi Windows Firewall hỏi thì chỉ cho phép **Private network**, không mở cổng 4000 ra Internet.

## Giấy phép

Mã nguồn công khai theo **[PolyForm Noncommercial 1.0.0](LICENSE.md)**: dùng, sửa, fork miễn phí cho mục đích cá nhân, học tập, phi lợi nhuận. Dùng để kiếm tiền (show/giải đấu có thu phí hoặc tài trợ, agency, bán lại, làm dịch vụ) cần **giấy phép thương mại** từ tác giả. Chi tiết: [COMMERCIAL.md](COMMERCIAL.md).
