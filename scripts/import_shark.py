"""把「鲨鱼记账」(com.shark.jizhang) 的记录转换成本 App 个人账本可以导入的备份 JSON。

用法（在电脑上运行，只用到 Python 自带的库）：

    py scripts/import_shark.py 20261214_210414.zip
    py scripts/import_shark.py 20261214_210414.zip -o shark-import.json --cny-before 2023-01-01

输入可以是：
  - 小米手机「备份」导出的 zip（里面有 鲨鱼记账(com.shark.jizhang).bak）
  - 那个 .bak 文件本身
  - 已经取出来的 shark_account.db

生成的 JSON 发到手机上，在 App 的「设置 → 导入备份」里选它。
导入会和现有数据合并；每条记录的 id 固定（shark-<原 id>），重复导入不会重复记账。
"""

import argparse
import json
import os
import shutil
import sqlite3
import sys
import tarfile
import tempfile
import zipfile
import zlib
from collections import Counter

PKG = 'com.shark.jizhang'
DB_NAME = 'shark_account.db'

# 鲨鱼记账分类 id → 本 App 分类 id
CAT_MAP = {
    # 支出
    'e100': 'meal',  # 餐饮
    'e101': 'shopping',  # 购物
    'e102': 'daily',  # 日用
    'e103': 'traffic',  # 交通
    'e104': 'grocery',  # 蔬菜
    'e105': 'fruit',  # 水果
    'e106': 'snack',  # 零食
    'e107': 'sport',  # 运动
    'e108': 'fun',  # 娱乐
    'e109': 'phone',  # 通讯
    'e110': 'clothes',  # 服饰
    'e111': 'beauty',  # 美容
    'e112': 'housing',  # 住房
    'e113': 'furniture',  # 居家
    'e114': 'family',  # 孩子
    'e115': 'family',  # 长辈
    'e116': 'treat',  # 社交
    'e117': 'travel',  # 旅行
    'e118': 'alcohol',  # 烟酒
    'e119': 'digital',  # 数码
    'e120': 'car',  # 汽车
    'e121': 'health',  # 医疗
    'e122': 'study',  # 书籍
    'e123': 'study',  # 学习
    'e124': 'pet',  # 宠物
    'e125': 'redpacket',  # 礼金
    'e126': 'gift',  # 礼物
    'e127': 'other',  # 办公
    'e128': 'repair',  # 维修
    'e129': 'donate',  # 捐赠
    'e130': 'other',  # 彩票
    'e1131': 'family',  # 亲友
    'e1132': 'express',  # 快递
    'e98001': 'game',  # 游戏
    'e98002': 'movie',  # 电影
    'e98004': 'drink',  # 奶茶
    'e98005': 'beauty',  # 美甲
    'e98006': 'fun',  # 出去玩
    # 收入
    'i100': 'salary',  # 工资
    'i101': 'parttime',  # 兼职
    'i102': 'invest',  # 理财
    'i103': 'gift_in',  # 礼金
    'i104': 'other_in',  # 其它
}


class ZlibReader:
    """压缩过的安卓备份：边读边解压"""

    def __init__(self, f):
        self.f = f
        self.z = zlib.decompressobj()
        self.buf = b''

    def read(self, n=-1):
        while n < 0 or len(self.buf) < n:
            chunk = self.f.read(1 << 20)
            if not chunk:
                self.buf += self.z.flush()
                break
            self.buf += self.z.decompress(chunk)
        if n < 0:
            n = len(self.buf)
        out, self.buf = self.buf[:n], self.buf[n:]
        return out


def open_bak(path):
    """返回 .bak 内容的二进制流"""
    if zipfile.is_zipfile(path):
        z = zipfile.ZipFile(path)
        baks = [n for n in z.namelist() if n.endswith('.bak')]
        name = next((n for n in baks if PKG in n), baks[0] if baks else None)
        if not name:
            sys.exit('zip 里没有找到 .bak 备份文件')
        print(f'读取 {name}')
        return z.open(name)
    return open(path, 'rb')


def tar_stream(f):
    """跳过小米备份头和安卓备份头，返回里面 tar 的流"""
    line = f.readline()
    if line.startswith(b'MIUI BACKUP'):
        while line and line != b'ANDROID BACKUP\n':
            line = f.readline()
    if line != b'ANDROID BACKUP\n':
        sys.exit('不是安卓 / 小米备份文件')
    f.readline()  # 版本
    compressed = f.readline().strip()
    encryption = f.readline().strip()
    if encryption != b'none':
        sys.exit('备份设置了密码，无法读取')
    return ZlibReader(f) if compressed == b'1' else f


def extract_db(path, workdir):
    """从备份里取出 shark_account.db（连同 -wal / -journal），返回本地路径"""
    if path.endswith('.db'):
        dst = os.path.join(workdir, DB_NAME)
        for suffix in ('', '-wal', '-shm', '-journal'):
            if os.path.exists(path + suffix):
                shutil.copy(path + suffix, dst + suffix)
        return dst
    want = f'apps/{PKG}/db/{DB_NAME}'
    found = False
    with tarfile.open(fileobj=tar_stream(open_bak(path)), mode='r|', ignore_zeros=True) as t:
        for m in t:
            if m.isfile() and m.name.startswith(want):
                dst = os.path.join(workdir, os.path.basename(m.name))
                with open(dst, 'wb') as w:
                    shutil.copyfileobj(t.extractfile(m), w)
                found = found or m.name == want
    if not found:
        sys.exit(f'备份里没有找到 {DB_NAME}，确认是鲨鱼记账的备份')
    return os.path.join(workdir, DB_NAME)


def convert(db_path, cny_before):
    con = sqlite3.connect(db_path)
    try:
        rows = con.execute(
            """select d.client_id, d.record_id, d.account, d.year, d.month, d.day, d.date, d.ctime,
                      d.remark, d.cid, c.category_name, c.category_type_main
                 from account_detail d left join category c on c.category_id = d.cid
                order by d.date"""
        ).fetchall()
    finally:
        con.close()  # Windows 上不关掉的话临时文件删不了
    out, skipped = [], []
    for client_id, record_id, account, y, mo, dd, ts, ctime, remark, cid, cname, ctype in rows:
        amount = round(abs(account or 0) * 100)
        try:
            date = f'{int(y):04d}-{int(mo):02d}-{int(dd):02d}'
        except (TypeError, ValueError):
            skipped.append((record_id, '日期不对'))
            continue
        if amount <= 0:
            skipped.append((record_id, '金额为 0'))
            continue
        kind = 'in' if ctype == 'income' or str(cid).startswith('i') else 'out'
        note = (remark or '').strip()
        category = CAT_MAP.get(cid)
        if not category:
            # 没对上的分类：放进「其他」，原分类名写进备注
            category = 'other_in' if kind == 'in' else 'other'
            if cname:
                note = f'{cname} {note}'.strip()
        created = int(ts or ctime or 0) or 1
        out.append(
            {
                'id': f'shark-{client_id or record_id}',
                'kind': kind,
                'date': date,
                'amount': amount,
                'currency': 'CNY' if date < cny_before else 'CAD',
                'category': category,
                'note': note,
                'createdAt': created,
                'updatedAt': created,
                'source': 'shark',
            }
        )
    return out, skipped


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description='鲨鱼记账 → 个人账本')
    ap.add_argument('input', help='小米备份 zip、.bak 或 shark_account.db')
    ap.add_argument('-o', '--output', default='shark-import.json', help='输出文件（默认 shark-import.json）')
    ap.add_argument('--cny-before', default='2023-01-01', help='这一天之前的记录按人民币算（默认 2023-01-01）')
    args = ap.parse_args()

    with tempfile.TemporaryDirectory() as tmp:
        records, skipped = convert(extract_db(args.input, tmp), args.cny_before)

    data = {'app': 'couple-ledger', 'source': 'shark-jizhang', 'version': 4, 'mine': records}
    with open(args.output, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)

    print(f'\n共 {len(records)} 条 → {args.output}')
    if records:
        print(f'日期 {records[0]["date"]} ~ {records[-1]["date"]}')
    for (kind, cur), n in sorted(Counter((r['kind'], r['currency']) for r in records).items()):
        total = sum(r['amount'] for r in records if r['kind'] == kind and r['currency'] == cur) / 100
        print(f'  {"收入" if kind == "in" else "支出"} {cur}: {n} 条，合计 {total:,.2f}')
    print('分类：', ', '.join(f'{c} {n}' for c, n in Counter(r['category'] for r in records).most_common()))
    if skipped:
        print(f'跳过 {len(skipped)} 条：', skipped[:10])


if __name__ == '__main__':
    main()
