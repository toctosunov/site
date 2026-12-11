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
  apiKey: "ЗАМЕНИТЕ_НА_СВОЙ_apiKey",
  authDomain: "ЗАМЕНИТЕ_НА_СВОЙ_authDomain",
  projectId: "ЗАМЕНИТЕ_НА_СВОЙ_projectId",
  storageBucket: "ЗАМЕНИТЕ_НА_СВОЙ_storageBucket",
  messagingSenderId: "ЗАМЕНИТЕ_НА_СВОЙ_messagingSenderId",
  appId: "ЗАМЕНИТЕ_НА_СВОЙ_appId",
};
