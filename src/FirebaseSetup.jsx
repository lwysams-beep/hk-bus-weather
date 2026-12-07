import { useEffect, useState } from "react";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  doc,
  getDocFromServer,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";

import { auth, db, firebaseSetupError } from "./firebase";
import "./FirebaseSetup.css";

function errorMessage(error) {
  switch (error?.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "電郵或密碼不正確，請檢查後再試。";

    case "auth/invalid-email":
      return "電郵格式不正確。";

    case "auth/too-many-requests":
      return "嘗試次數過多，請稍後再試。";

    case "auth/operation-not-allowed":
      return "Firebase 尚未啟用 Email/Password 登入方式。";

    case "auth/unauthorized-domain":
      return "目前網域未獲授權。請檢查 Firebase Authentication 的 Authorized domains。";

    case "auth/network-request-failed":
      return "網絡連線失敗，請檢查網絡後再試。";

    case "permission-denied":
      return "Firestore 拒絕存取。請檢查安全規則及管理員 UID。";

    case "unavailable":
      return "暫時無法連接 Firestore，請檢查網絡後再試。";

    default:
      return error?.code
        ? `操作失敗：${error.code}`
        : "操作失敗，請檢查 Firebase 設定及瀏覽器主控台。";
  }
}

export default function FirebaseSetup() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    if (!auth) {
      setCheckingAuth(false);
      return undefined;
    }

    const unsubscribe = onAuthStateChanged(
      auth,
      (currentUser) => {
        setUser(currentUser);
        setCheckingAuth(false);
      },
      (error) => {
        console.error("讀取登入狀態失敗：", error);
        setMessage(errorMessage(error));
        setIsError(true);
        setCheckingAuth(false);
      }
    );

    return unsubscribe;
  }, []);

  async function handleLogin(event) {
    event.preventDefault();

    if (!auth || busy) return;

    setBusy(true);
    setMessage("");
    setIsError(false);

    try {
      await signInWithEmailAndPassword(
        auth,
        email.trim(),
        password
      );

      setPassword("");
      setMessage("登入成功。現在可以測試 Firestore 連線。");
    } catch (error) {
      console.error("登入失敗：", error);
      setMessage(errorMessage(error));
      setIsError(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestFirestore() {
    if (!db || !user || busy) return;

    setBusy(true);
    setMessage("正在測試 Firestore 讀寫，請稍候…");
    setIsError(false);

    try {
      // 只寫入此帳戶自己的測試文件。
      // 不會上傳或修改目前的巴士路線。
      const testRef = doc(db, "connectionTests", user.uid);

      await setDoc(testRef, {
        message: "Firebase connection test",
        updatedAt: serverTimestamp(),
      });

      // 從伺服器讀取，確認不只是讀到本機快取。
      const snapshot = await getDocFromServer(testRef);

      if (!snapshot.exists()) {
        throw new Error("測試文件不存在");
      }

      setMessage(
        "成功：已登入，並完成 Firestore 伺服器讀寫測試。"
      );
    } catch (error) {
      console.error("Firestore 測試失敗：", error);
      setMessage(errorMessage(error));
      setIsError(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (!auth || busy) return;

    setBusy(true);
    setMessage("");
    setIsError(false);

    try {
      await signOut(auth);
      setMessage("已登出。");
    } catch (error) {
      console.error("登出失敗：", error);
      setMessage(errorMessage(error));
      setIsError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card firebase-setup" aria-label="Firebase 連線測試">
      <h2>🔐 Firebase 連線測試</h2>

      <p className="firebase-intro">
        此區只測試登入及資料庫連線，現有巴士設定仍儲存在本機。
      </p>

      {firebaseSetupError ? (
        <p className="firebase-message firebase-error" role="alert">
          {firebaseSetupError}
        </p>
      ) : checkingAuth ? (
        <p className="firebase-intro">正在檢查登入狀態…</p>
      ) : user ? (
        <div className="firebase-signed-in">
          <p>
            已登入：<strong>{user.email || "管理員帳戶"}</strong>
          </p>

          <div className="firebase-actions">
            <button
              type="button"
              onClick={handleTestFirestore}
              disabled={busy}
            >
              {busy ? "處理中…" : "測試 Firestore 讀寫"}
            </button>

            <button
              type="button"
              className="firebase-secondary"
              onClick={handleLogout}
              disabled={busy}
            >
              登出
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleLogin} className="firebase-form">
          <label htmlFor="firebase-email">管理員電郵</label>
          <input
            id="firebase-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            required
          />

          <label htmlFor="firebase-password">密碼</label>
          <input
            id="firebase-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />

          <button type="submit" disabled={busy}>
            {busy ? "登入中…" : "登入"}
          </button>
        </form>
      )}

      {message && !firebaseSetupError && (
        <p
          className={`firebase-message ${isError ? "firebase-error" : ""}`}
          role={isError ? "alert" : "status"}
        >
          {message}
        </p>
      )}
    </section>
  );
}
