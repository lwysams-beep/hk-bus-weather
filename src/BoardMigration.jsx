import { useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import {
  doc,
  getDocFromServer,
  runTransaction,
  serverTimestamp,
} from "firebase/firestore";

import { auth, db, firebaseSetupError } from "./firebase";

const ROUTES_KEY = "hk-bus-board-settings-v1";
const COLORS_KEY = "hk-bus-board-group-colors-v1";

function readLocalSettings() {
  // 保留原始字串，方便上傳前檢查設定有否變動。
  const routesText = localStorage.getItem(ROUTES_KEY);
  const colorsText = localStorage.getItem(COLORS_KEY);

  if (routesText === null) {
    throw new Error("找不到本機路線設定，已停止上傳。");
  }

  let routes;
  let groupColors;

  try {
    routes = JSON.parse(routesText);
  } catch {
    throw new Error("本機路線資料無法解析，已停止上傳。");
  }

  if (!Array.isArray(routes) || routes.length === 0) {
    throw new Error("本機路線不是有效陣列或沒有路線，已停止上傳。");
  }

  const invalidRoute = routes.find(
    (item) =>
      !item ||
      typeof item !== "object" ||
      typeof item.id !== "string" ||
      typeof item.route !== "string" ||
      typeof item.group !== "string" ||
      typeof item.stopId !== "string"
  );

  if (invalidRoute) {
    throw new Error("有路線缺少必要資料，已停止上傳。");
  }

  if (colorsText === null) {
    // 沒有自訂顏色時，保留空物件。
    // 現有頁面仍會按分組名稱使用預設顏色。
    groupColors = {};
  } else {
    try {
      groupColors = JSON.parse(colorsText);
    } catch {
      throw new Error("本機分組顏色無法解析，已停止上傳。");
    }

    if (
      !groupColors ||
      typeof groupColors !== "object" ||
      Array.isArray(groupColors)
    ) {
      throw new Error("本機分組顏色格式不正確，已停止上傳。");
    }
  }

  return {
    routes,
    groupColors,
    routesText,
    colorsText,
  };
}

function routeCompany(item) {
  return item.company === "CTB" ? "城巴" : "九巴／龍運";
}

export default function BoardMigration() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState("info");

  useEffect(() => {
    if (!auth) {
      setCheckingAuth(false);
      return undefined;
    }

    return onAuthStateChanged(
      auth,
      (currentUser) => {
        setUser(currentUser);
        setCheckingAuth(false);
      },
      () => {
        setUser(null);
        setCheckingAuth(false);
        setMessageType("error");
        setMessage("無法確認登入狀態，請重新整理頁面再試。");
      }
    );
  }, []);

  function preparePreview() {
    setMessage("");

    try {
      const local = readLocalSettings();
      setPreview(local);
      setMessageType("info");
      setMessage("請檢查以下路線；確認後才按上傳按鈕。");
    } catch (error) {
      setPreview(null);
      setMessageType("error");
      setMessage(error.message || "無法讀取本機設定。");
    }
  }

  async function uploadOnce() {
    if (!db || !auth || !preview || busy) return;

    if (!auth.currentUser) {
      setMessageType("error");
      setMessage("請先在 Firebase 連線測試區登入管理員帳戶。");
      return;
    }

    // 如果預覽後有人改過本機設定，要求重新預覽。
    try {
      const currentRoutes = localStorage.getItem(ROUTES_KEY);
      const currentColors = localStorage.getItem(COLORS_KEY);

      if (
        currentRoutes !== preview.routesText ||
        currentColors !== preview.colorsText
      ) {
        setPreview(null);
        setMessageType("error");
        setMessage("本機設定已改變，請重新讀取及檢查路線。");
        return;
      }
    } catch {
      setMessageType("error");
      setMessage("無法再次讀取本機設定，已停止上傳。");
      return;
    }

    const confirmed = window.confirm(
      `確定將這 ${preview.routes.length} 條本機路線備份到 Firestore？\n\n` +
        "若雲端顯示板已存在，程式會停止，不會覆蓋。"
    );

    if (!confirmed) return;

    setBusy(true);
    setMessageType("info");
    setMessage("正在檢查雲端並建立備份，請稍候…");

    const boardRef = doc(db, "boards", "main");

    try {
      const created = await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(boardRef);

        if (snapshot.exists()) {
          return false;
        }

        transaction.set(boardRef, {
          schemaVersion: 1,
          routes: preview.routes,
          groupColors: preview.groupColors,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return true;
      });

      if (!created) {
        setMessageType("error");
        setMessage(
          "雲端 boards/main 已存在，沒有覆蓋任何資料。請先用雲端檢查功能查看。"
        );
        return;
      }

      // 上傳成功後，再向伺服器讀取，確認路線數量。
      try {
        const snapshot = await getDocFromServer(boardRef);
        const data = snapshot.exists() ? snapshot.data() : null;

        if (
          !data ||
          !Array.isArray(data.routes) ||
          data.routes.length !== preview.routes.length
        ) {
          setMessageType("error");
          setMessage(
            "上傳已完成，但伺服器回讀的路線數量不符，請先檢查 Firestore，暫不要切換同步。"
          );
          return;
        }

        setPreview(null);
        setMessageType("success");
        setMessage(
          `備份成功：已從伺服器確認 ${data.routes.length} 條路線。` +
            "本機資料沒有刪除；跨裝置同步尚未啟用。"
        );
      } catch {
        setMessageType("error");
        setMessage(
          "上傳已完成，但未能再次從伺服器確認。請用「雲端顯示板檢查」查看，暫不要重複上傳。"
        );
      }
    } catch (error) {
      console.error("雲端備份失敗：", error);

      setMessageType("error");

      if (error?.code === "permission-denied") {
        setMessage(
          "Firestore 拒絕寫入。請確認已登入管理員帳戶，並檢查 boards/main 的安全規則。"
        );
      } else {
        setMessage(
          `未能確認備份結果${error?.code ? `（${error.code}）` : ""}。` +
            "請先檢查網絡，並用「雲端顯示板檢查」確認文件狀態，再決定是否重試。"
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card firebase-setup" aria-label="本機設定雲端備份">
      <h2>☁️ 本機設定雲端備份</h2>

      <p className="firebase-intro">
        此步驟只建立一次雲端備份，不會刪除本機資料，
        亦未啟用跨裝置同步。
      </p>

      {firebaseSetupError ? (
        <p className="firebase-message firebase-error" role="alert">
          {firebaseSetupError}
        </p>
      ) : checkingAuth ? (
        <p className="firebase-intro">正在檢查登入狀態…</p>
      ) : (
        <>
          <p className="firebase-intro">
            {user
              ? `已登入：${user.email || "Firebase 帳戶"}`
              : "請先在上方 Firebase 連線測試區登入。"}
          </p>

          <div className="firebase-actions">
            <button
              type="button"
              className="firebase-secondary"
              onClick={preparePreview}
              disabled={busy}
            >
              讀取本機設定
            </button>

            {preview && (
              <button
                type="button"
                onClick={uploadOnce}
                disabled={busy || !user}
              >
                {busy ? "處理中…" : "確認並上傳備份"}
              </button>
            )}
          </div>

          {preview && (
            <div className="board-check-result">
              <p>
                <strong>準備上傳：{preview.routes.length} 條路線</strong>
              </p>

              <ul>
                {preview.routes.map((item, index) => (
                  <li key={`${item.id}-${index}`}>
                    {item.group} · {routeCompany(item)} {item.route}
                    {item.destination ? ` 往${item.destination}` : ""}
                    {item.stopName ? ` · ${item.stopName}` : ""}
                  </li>
                ))}
              </ul>

              <p>
                自訂分組顏色：{Object.keys(preview.groupColors).length} 個
                {preview.colorsText === null ? "（使用預設顏色）" : ""}
              </p>
            </div>
          )}
        </>
      )}

      {message && !firebaseSetupError && (
        <p
          className={`firebase-message ${
            messageType === "error" ? "firebase-error" : ""
          }`}
          role={messageType === "error" ? "alert" : "status"}
        >
          {message}
        </p>
      )}
    </section>
  );
}
