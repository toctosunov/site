// Конфигурация Firebase-проекта.
//
// ЭТО ЕДИНСТВЕННЫЙ ФАЙЛ, который нужно заполнить реальными значениями.
// Ключи здесь — это НЕ секретные пароли, их можно спокойно хранить в открытом
// репозитории: доступ к данным ограничивается правилами безопасности Firestore
// (см. firestore.rules), а не секретностью этих значений.
//
// Где взять: Firebase Console → Project settings (шестерёнка) → вкладка General →
// раздел "Your apps" → веб-приложение (</>) → блок кода firebaseConfig.
//
// Просто замените значения ниже на свои и сохраните файл — больше ничего
// менять не нужно, ни в app.js, ни в admin.js.

export const firebaseConfig = {
  apiKey: "AIzaSyA2CcULAR9QjpZ5ebx4DCr2GvHkBjDyva8",
  authDomain: "infosite-4f5b2.firebaseapp.com",
  projectId: "infosite-4f5b2",
  storageBucket: "infosite-4f5b2.firebasestorage.app",
  messagingSenderId: "128127097650",
  appId: "1:128127097650:web:60737f69ed4d65e1ca952b",
};

// Ключ сайта reCAPTCHA Enterprise для App Check (нужен генерации вопросов).
// Это публичный ключ, не секрет. Пока пусто — App Check не подключается.
export const recaptchaSiteKey = "";
