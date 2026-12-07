import { initializeApp, getApp, getApps } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyBQRe_Ggjc-w3TJ37n2aCmqXM_71YJPxU8",
  authDomain: "hk-bus-weather.firebaseapp.com",
  projectId: "hk-bus-weather",
  appId: "1:1057495317139:web:e1dbe81dc653ccb382ab66",
};


const missingFields = Object.entries(firebaseConfig)
  .filter(([, value]) => !value || String(value).trim() === "")
  .map(([key]) => key);

let auth = null;
let db = null;
let firebaseSetupError = "";

if (missingFields.length > 0) {
  firebaseSetupError =
    `Firebase 設定未填妥：${missingFields.join("、")}。` +
    "請檢查 .env.local，並重新啟動開發伺服器。";
} else {
  try {
    const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

    auth = getAuth(app);
    db = getFirestore(app);
  } catch (error) {
    console.error("Firebase 初始化失敗：", error);
    firebaseSetupError =
      "Firebase 初始化失敗，請檢查專案設定及瀏覽器主控台。";
  }
}

export { auth, db, firebaseSetupError };
