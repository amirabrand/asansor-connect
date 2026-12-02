# AsansoR VPN — سورس کامل پروژه

سورس کامل فروشگاه VPN شامل **ربات فروش تلگرام** (@asansorvpn_bot) و **اکستنشن کروم AsansoR Connect نسخه 1.3.0**.

> دانلود اکستنشن (ZIP آماده برای نصب): https://abaronline.ir/shop/files/asansor-connect.zip

---

## ساختار پروژه

```
.
├── bot/                        # ربات فروش تلگرام (Python / aiogram)
│   ├── bot.py                  # سورس کامل ربات (~۲۳۰۰ خط)
│   ├── config.example.json     # نمونه فایل تنظیمات — بدون اسرار واقعی
│   ├── abaronline-bot.service  # یونیت systemd برای اجرای دائمی روی سرور
│   └── webapp/
│       └── index.html          # فروشگاه مدرن (Telegram Mini App)
└── extension/                  # اکستنشن کروم AsansoR Connect v1.3.0
    ├── manifest.json           # نسخه ریپو بدون فیلد icons
    ├── background.js           # سرویس‌ورکر MV3 — اعمال/پاک‌سازی خودکار پروکسی
    ├── popup.html / popup.css / popup.js
    └── README.txt              # راهنمای نصب فارسی
```

---

## ربات تلگرام

ربات فروش با:
- پلن‌های ۱۵/۳۰ گیگ × ۱/۳/۶/۱۲ ماهه، حجم کل بدون ریست
- پرداخت کارت‌به‌کارت (تأیید دستی مدیر) + درگاه ارز دیجیتال **OxaPay** (خودکار)
- ساخت خودکار حساب روی پنل **Remnawave** و ارسال لینک اشتراک
- کیف پول، سیستم دعوت دوستان، watchdog حجم/انقضا (۸۰٪/۹۵٪/۱۰۰٪ و ۳ روز مانده)
- اکستنشن کروم اختصاصی با پروکسی HTTPS اختصاصی هر کاربر (gost)
- فروشگاه Mini App با ظاهر شیشه‌ای

### اجرا

```bash
python3 -m venv venv && ./venv/bin/pip install aiogram aiohttp
cp bot/config.example.json bot/config.json   # سپس مقادیر واقعی را وارد کنید
sudo cp bot/abaronline-bot.service /etc/systemd/system/
sudo systemctl enable --now abaronline-bot
```

---

## اکستنشن کروم v1.3.0

اتصال مستقیم داخل مرورگر بدون نصب برنامه:
- دو حالت: **اتصال مستقیم AsansoR** (پروکسی HTTPS سرور) و **هسته محلی** (v2rayN/Hiddify)
- تست اتصال با نمایش IP خروجی + عیب‌یابی دقیق «اعمال نشدن پروکسی» (سیاست مدیریتی / اکستنشن دیگر) با پیام قابل ارسال به پشتیبانی
- اعمال با تأیید خواندن‌باز (read-back verify) + یک تلاش مجدد خودکار (self-heal)
- کپی اطلاعات بدون نویسه‌های مخفی RTL هنگام کپی از تلگرام

### نصب

1. ZIP رسمی بالا را دانلود و Extract کنید.
2. در کروم `chrome://extensions` را باز کنید، **Developer mode** را روشن کنید.
3. **Load unpacked** و انتخاب پوشه Extract شده.
4. نام کاربری و رمز را از ربات تلگرام بگیرید و «اتصال» بزنید.

> نکته: نسخه داخل این ریپو فیلد `icons` ندارد (فایل‌های باینری در ریپو نیست). برای نصب واقعی، ZIP رسمی بالا را استفاده کنید؛ در نسخه ریپو فقط آیکون نوار ابزار نمایش داده نمی‌شود و عملکرد کامل است.

---

## امنیت

- `config.json` واقعی (توکن ربات، کلید OxaPay، رمز پنل)، دیتابیس `data/bot.db` و لاگ‌ها هرگز کامیت نمی‌شوند — در `.gitignore` هستند.
- پیش از اجرا، `config.example.json` را به `config.json` کپی و مقادیر واقعی را جای‌گذاری کنید.
- یک نمونه عدد در متن پنل مدیریت ربات (شناسه ادمین) در نسخه عمومی به `123456789` تغییر داده شده است.

---

پشتیبانی: [@asansorvpn_bot](https://t.me/asansorvpn_bot) — https://abaronline.ir
