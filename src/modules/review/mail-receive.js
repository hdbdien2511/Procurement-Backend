// Một lượt nhận thư, không phụ thuộc giao thức. Thuần logic: đọc, ghi qua hàm truyền vào.
const MAX_RETRIES = 3;
const MAX_PER_POLL = 200;

/*
 * session: {baseline() -> state, list(state) -> {state, items: [{id, size, from, subject}], more}, fetch(item) -> Buffer | null}
 * Lỗi có e.network = true là lỗi kết nối: dừng lượt, không tính vào số lần thử của thư.
 */
async function receive(session, stored, { key, maxBytes, handle, skip, save }) {
  if (!stored || stored.key !== key) {
    // Lần đầu hoặc đổi hộp thư: bỏ qua toàn bộ thư đang có.
    await save({ key, state: await session.baseline(), pending: [], retries: 0 });
    return { received: 0, baseline: true, error: null };
  }
  const cursor = { ...stored, pending: [...stored.pending] };
  const oversize = `Thư vượt ${Math.round(maxBytes / 1048576)} MB, không xử lý. Người gửi cần nộp trên cổng.`;
  let received = 0;
  let handled = 0;
  let more = true;
  const done = async () => {
    cursor.pending.shift();
    cursor.retries = 0;
    handled += 1;
    await save(cursor);
  };
  for (let round = 0; round < MAX_PER_POLL && handled < MAX_PER_POLL; round += 1) {
    if (!cursor.pending.length) {
      if (!more) break;
      const next = await session.list(cursor.state);
      cursor.state = next.state;
      cursor.pending = [...next.items];
      cursor.retries = 0;
      more = next.more;
      await save(cursor);
    }
    while (cursor.pending.length) {
      const item = cursor.pending[0];
      try {
        if (item.size > maxBytes) await skip(item, oversize);
        else {
          const raw = await session.fetch(item);
          if (raw && raw.length > maxBytes) await skip(item, oversize);
          else if (raw) {
            await handle(raw, item);
            received += 1;
          }
        }
        await done();
      } catch (e) {
        if (e.network) throw e;
        cursor.retries += 1;
        if (cursor.retries <= MAX_RETRIES) {
          await save(cursor);
          return { received, baseline: false, error: e };
        }
        await skip(item, `Xử lý lỗi ${cursor.retries} lần, đã bỏ qua.`);
        await done();
      }
    }
  }
  return { received, baseline: false, error: null };
}

module.exports = { MAX_RETRIES, receive };
