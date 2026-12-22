# -*- coding: utf-8 -*-
"""試験用の「手書きをスキャンした」見本ファイルを作る（内容はすべて架空）
    python tools/make_samples.py 出力フォルダ
作るときだけ Pillow が要る。できた見本を使う側には要らない。
"""
import os, random, sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
F = r"C:\Windows\Fonts"


def font(size, names):
    for n in names:
        p = os.path.join(F, n)
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    raise SystemExit("日本語フォントが見つかりません")


PRINT = lambda s: font(s, ["YuGothM.ttc", "meiryo.ttc", "msgothic.ttc"])
HAND = lambda s: font(s, ["HGRGY.TTC", "HGRSKP.TTF", "UDDigiKyokashoN-R.ttc", "yumin.ttf", "msmincho.ttc"])
W, H = 1240, 1754  # A4・150dpi


def hand(img, x, y, text, size=34):
    """1文字ずつ、位置と傾きを少しずらして手書きらしく見せる"""
    for ch in text:
        t = Image.new("L", (size * 2, size * 2), 0)
        ImageDraw.Draw(t).text((size // 2, size // 2), ch, font=HAND(size + random.randint(-2, 2)), fill=255)
        t = t.rotate(random.uniform(-6, 6), resample=Image.BICUBIC)
        img.paste((25, 35, 90), (int(x - size // 2), int(y - size // 2 + random.randint(-3, 3))), t)
        x += size * (0.62 if ord(ch) < 128 else 1.0)


def page(title, rows, table=None, signs=None):
    img = Image.new("RGB", (W, H), (250, 249, 245)); d = ImageDraw.Draw(img)
    d.text((90, 90), title, font=PRINT(40), fill=0); d.line((90, 150, W - 90, 150), fill=0, width=4)
    d.text((W - 420, 60), "【試験用の見本・架空の内容】", font=PRINT(22), fill=(170, 0, 0))
    y = 185
    for label, val, h in rows:
        d.rectangle((90, y, W - 90, y + h), outline=0, width=2); d.rectangle((90, y, 380, y + h), outline=0, width=2, fill=(225, 225, 225))
        d.text((104, y + 16), label, font=PRINT(26), fill=0)
        for i, ln in enumerate(val.split("\n")):
            hand(img, 400, y + 14 + i * 48, ln)
        y += h
    if table:
        y += 30
        cols = [90, 190, 480, 780, 910, W - 90]
        for r, row in enumerate(table):
            h = 50 if r == 0 else 150
            for c, v in enumerate(row):
                d.rectangle((cols[c], y, cols[c + 1], y + h), outline=0, width=2, fill=(225, 225, 225) if r == 0 or c == 0 else None)
                if r == 0 or c == 0:
                    d.text((cols[c] + 10, y + 12), v, font=PRINT(23), fill=0)
                else:
                    for i, ln in enumerate(v.split("\n")):
                        hand(img, cols[c] + 12, y + 14 + i * 42, ln, 27)
            y += h
    if signs:
        y += 40
        for who, name, day in signs:
            d.text((90, y + 10), who, font=PRINT(26), fill=0); hand(img, 440, y + 4, name, 40); hand(img, 800, y + 8, day, 32)
            d.line((420, y + 62, W - 90, y + 62), fill=0, width=2); y += 90
    # スキャンらしく：わずかな傾き・ぼけ・ざらつき
    img = img.rotate(random.uniform(-0.6, 0.6), resample=Image.BICUBIC, fillcolor=(236, 235, 230)).filter(ImageFilter.GaussianBlur(0.6))
    noise = Image.effect_noise((W, H), 14).convert("RGB")
    return Image.blend(img, noise, 0.05)


def save_pdf(name, pages):
    pages[0].save(os.path.join(OUT, name), "PDF", resolution=150, save_all=True, append_images=pages[1:])


random.seed(7)
mon = [("利用者氏名", "架空 花子", 70), ("モニタリング実施日", "2026年12月15日", 70), ("計画作成者", "管理 責任者", 70),
       ("長期目標の振り返り", "希望の職種の求人に\n2件応募できた", 130), ("短期目標の振り返り", "週4日の通所が続いている", 80)]
tbl = [["", "目的", "自己評価", "評価", "職員より"],
       ["就労", "求職活動を行う", "求人を毎週見た", "達成", "次は面接の練習"],
       ["訓練", "PCの復習", "表計算が楽しい", "一部", "課題を続けます"]]
save_pdf("見本1_モニタリング_手書き_実施日12月15日.pdf",
         [page("移行支援 モニタリング 第2期", mon, tbl, [("本人 署名", "架空 花子", "12月16日"), ("サービス管理責任者 署名", "管理 責任者", "12月16日")]),
          page("移行支援 モニタリング 第2期（続き）", [("備考", "自己評価の欄を書き直しました", 90)])])
ase = lambda day: [("利用者氏名", "架空 花子", 70), ("作成年月日", day, 70), ("記録者", "担当 指導員", 70),
                   ("健康管理", "服薬 A  睡眠 B\n起床 A  金銭管理 A", 130), ("対人スキル", "挨拶 A  説明 B", 80), ("就労準備", "体力 B  心構え A", 80)]
save_pdf("見本2_アセスメント_手書き_作成日12月17日.pdf", [page("移行支援 アセスメントシート 第2期", ase("2026年12月17日"))])
save_pdf("見本3_日付まちがいの例_アセスメント_作成日12月10日.pdf", [page("移行支援 アセスメントシート 第2期", ase("2026年12月10日"))])
page("写真で撮ったモニタリング（PDFではない例）", mon).save(os.path.join(OUT, "見本4_PDFではない写真.png"))
for f in sorted(os.listdir(OUT)):
    print(f, os.path.getsize(os.path.join(OUT, f)) // 1024, "KB")
