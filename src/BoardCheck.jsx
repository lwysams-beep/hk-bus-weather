import { useState } from 'react';
import { doc, getDocFromServer } from 'firebase/firestore';
import { db, firebaseSetupError } from './firebase';

const ROUTES_KEY = 'hk-bus-board-settings-v1';
const COLORS_KEY = 'hk-bus-board-group-colors-v1';

// 只讀取本機資料，不修改 localStorage。
function inspectLocalSettings() {
  try {
    const routesText = localStorage.getItem(ROUTES_KEY);
    const colorsText = localStorage.getItem(COLORS_KEY);

    let routesMessage;
    let colorsMessage;

    if (routesText === null) {
      routesMessage = '此瀏覽器沒有找到路線儲存項目。';
    } else {
      try {
        const routes = JSON.parse(routesText);

        routesMessage = Array.isArray(routes)
          ? `找到 ${routes.length} 條路線記錄。`
          : '找到路線儲存項目，但資料格式不是陣列。';
      } catch {
        routesMessage = '找到路線儲存項目，但無法解析資料。';
      }
    }

    if (colorsText === null) {
      colorsMessage = '沒有找到自訂顏色儲存項目；分組可能正使用預設顏色。';
    } else {
      try {
        const colors = JSON.parse(colorsText);

        if (colors && typeof colors === 'object' && !Array.isArray(colors)) {
          colorsMessage = `找到 ${
            Object.keys(colors).length
          } 個自訂分組顏色記錄。`;
        } else {
          colorsMessage = '找到顏色儲存項目，但資料格式不正確。';
        }
      } catch {
        colorsMessage = '找到顏色儲存項目，但無法解析資料。';
      }
    }

    return { routesMessage, colorsMessage };
  } catch {
    return {
      routesMessage: '無法讀取瀏覽器儲存資料。',
      colorsMessage: '請檢查瀏覽器儲存權限。',
    };
  }
}

export default function BoardCheck() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  async function checkBoard() {
    const local = inspectLocalSettings();

    if (!db) {
      setResult({
        local,
        status: 'error',
        message: firebaseSetupError || 'Firebase 資料庫尚未初始化。',
      });
      return;
    }

    setBusy(true);
    setResult({ local, status: 'loading', message: '正在讀取伺服器…' });

    try {
      const snapshot = await getDocFromServer(doc(db, 'boards', 'main'));
      const projectId = db.app.options.projectId || '未能取得';

      if (!snapshot.exists()) {
        setResult({
          local,
          projectId,
          status: 'missing',
          message: '伺服器回覆：boards/main 文件目前不存在。',
        });
        return;
      }

      const data = snapshot.data();

      setResult({
        local,
        projectId,
        status: 'exists',
        message: '伺服器回覆：boards/main 文件已存在。',
        fieldNames: Object.keys(data),
      });
    } catch (error) {
      console.error('顯示板唯讀檢查失敗：', error);

      const message =
        error?.code === 'permission-denied'
          ? '讀取被拒絕。請檢查 boards/main 的 Firestore 安全規則。'
          : error?.code === 'unavailable'
          ? '無法連接 Firestore 伺服器。請檢查網絡後重試。'
          : `讀取失敗${error?.code ? `：${error.code}` : '，請稍後重試。'}`;

      setResult({
        local,
        projectId: db.app.options.projectId || '未能取得',
        status: 'error',
        message,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card board-check" aria-label="雲端顯示板檢查">
      <h2>☁️ 雲端顯示板檢查</h2>

      <p className="board-check-intro">
        此功能只讀取資料，不會上傳、修改或刪除設定。
      </p>

      <button type="button" onClick={checkBoard} disabled={busy}>
        {busy ? '檢查中…' : '檢查雲端及本機設定'}
      </button>

      {result && (
        <div className="board-check-result" role="status">
          {result.projectId && (
            <p>
              Firebase 專案：<strong>{result.projectId}</strong>
            </p>
          )}

          <p>
            <strong>雲端：</strong> {result.message}
          </p>

          {result.status === 'exists' && (
            <p>
              文件欄位：
              {result.fieldNames.length > 0
                ? result.fieldNames.join('、')
                : '文件沒有欄位'}
            </p>
          )}

          <p>
            <strong>本機路線：</strong> {result.local.routesMessage}
          </p>

          <p>
            <strong>本機顏色：</strong> {result.local.colorsMessage}
          </p>
        </div>
      )}
    </section>
  );
}
