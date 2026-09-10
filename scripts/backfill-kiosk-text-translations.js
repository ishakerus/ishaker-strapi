'use strict';

const path = require('path');
const Database = require('better-sqlite3');

// Missing customer-facing root values, written as concise kiosk UI copy.
// Existing shipped translations are preserved unless a key is listed in
// CORRECTIONS below because its current value is English, malformed, or tagged.
const VALUES = {
  de: {
    'Promocode.Active': 'Promo-Code\naktiviert',
    'Button.AlreadyPlacedCup': 'Becher bereits eingesetzt',
    'Button.CupIsNotDropped': 'Der Becher wurde nicht ausgegeben',
    'Message.WaitCup': 'Bitte warten Sie, bis der Becher ausgegeben wird.',
    'Message.CupsAreGonePutYourOwnOne':
      'Stellen Sie Ihren Becher hinein, um die Zubereitung zu starten, oder drücken Sie „Zurück“, um eine Rückerstattung zu erhalten.',
    'Error.TimeoutWaitingExternalGlass':
      'Die Wartezeit für den Becher ist abgelaufen. Wir erstatten Ihnen Ihr Geld.',
    'Message.WaitPlease': 'Bitte warten.',
    'Message.MachineIsWashing': 'Das Gerät wird gereinigt. Bitte warten...',
    'Text.done': 'Fertig',
    'Text.ModalWindow_Title': 'Zusammensetzung',
    'PromocodePanel.Header': 'Promo-Code',
    'PromocodePanel.InputFieldPlaceHolder': 'Promo-Code eingeben',
    'PromocodePanel.ValidationFailedHeader': 'Promo-Code nicht gefunden',
    'Text.CardCancel': 'Kauf abgebrochen',
  },
  it: {
    'Promocode.Active': 'Codice promozionale\nattivato',
    'Button.AlreadyPlacedCup': 'Bicchiere già inserito',
    'Button.CupIsNotDropped': 'Il bicchiere non è stato erogato',
    'Message.WaitCup': 'Attendi che venga erogato il bicchiere.',
    'Message.CupsAreGonePutYourOwnOne':
      'Posiziona il tuo bicchiere per avviare la preparazione oppure premi Indietro per ricevere un rimborso.',
    'Error.TimeoutWaitingExternalGlass':
      'Il tempo di attesa del bicchiere è scaduto. Ti rimborseremo.',
    'Message.WaitPlease': 'Attendi.',
    'Message.MachineIsWashing': 'La macchina è in fase di lavaggio. Attendi...',
    'Text.done': 'Fatto',
    'Text.ModalWindow_Title': 'Composizione',
    'PromocodePanel.Header': 'Codice promozionale',
    'PromocodePanel.InputFieldPlaceHolder': 'Inserisci il codice promozionale',
    'PromocodePanel.ValidationFailedHeader': 'Codice promozionale non trovato',
    'Text.CardCancel': 'Acquisto annullato',
  },
  pl: {
    'Promocode.Active': 'Kod promocyjny\naktywowany',
    'Button.AlreadyPlacedCup': 'Kubek jest już włożony',
    'Button.CupIsNotDropped': 'Kubek nie został wydany',
    'Message.WaitCup': 'Poczekaj na wydanie kubka.',
    'Message.CupsAreGonePutYourOwnOne':
      'Umieść swój kubek, aby rozpocząć przygotowanie, lub naciśnij Wstecz, aby otrzymać zwrot pieniędzy.',
    'Error.TimeoutWaitingExternalGlass':
      'Czas oczekiwania na kubek upłynął. Zwrócimy Ci pieniądze.',
    'Message.WaitPlease': 'Proszę czekać.',
    'Message.MachineIsWashing': 'Trwa mycie urządzenia. Proszę czekać...',
    'Text.done': 'Gotowe',
    'Text.ModalWindow_Title': 'Skład',
    'PromocodePanel.Header': 'Kod promocyjny',
    'PromocodePanel.InputFieldPlaceHolder': 'Wpisz kod promocyjny',
    'PromocodePanel.ValidationFailedHeader': 'Nie znaleziono kodu promocyjnego',
    'Text.CardCancel': 'Zakup anulowany',
    'Button.Pay': 'Zapłać',
    'Text.NotEnoughMoney': 'Za mało środków.',
    'Text.NoPrepBegin':
      'Przepraszamy, wystąpił nieznany błąd.\nPrzygotowanie nie rozpoczęło się. Zwrócimy pieniądze.',
    'Message.MixerWash': 'Trwa płukanie miksera. Proszę czekać...',
  },
  ar: {
    'Promocode.Active': 'تم تفعيل\nالرمز الترويجي',
    'Button.AlreadyPlacedCup': 'تم وضع الكوب بالفعل',
    'Button.CupIsNotDropped': 'لم يتم إخراج الكوب',
    'Message.WaitCup': 'يُرجى الانتظار حتى يتم إخراج الكوب.',
    'Message.CupsAreGonePutYourOwnOne':
      'ضع كوبك لبدء التحضير، أو اضغط على رجوع لاسترداد المبلغ.',
    'Error.TimeoutWaitingExternalGlass':
      'انتهت مهلة انتظار الكوب. سنعيد إليك المبلغ.',
    'Message.WaitPlease': 'يُرجى الانتظار.',
    'Text.done': 'تم',
    'Text.ModalWindow_Title': 'المكونات',
    'PromocodePanel.Header': 'الرمز الترويجي',
    'PromocodePanel.InputFieldPlaceHolder': 'أدخل الرمز الترويجي',
    'PromocodePanel.ValidationFailedHeader': 'الرمز الترويجي غير موجود',
    'Text.CardCancel': 'تم إلغاء الشراء',
    'Button.Pay': 'ادفع',
    'Button.EnterPromocode': 'أدخل الرمز الترويجي',
    'Text.NoPrepBegin':
      'عذرًا، حدث خطأ غير معروف.\nلم يبدأ تحضير المشروب، وسنعيد إليك المبلغ.',
    'Message.MixerWash': 'جارٍ غسل الخلاط. يُرجى الانتظار...',
    'Message.MachineIsWashing': 'جارٍ تنظيف الجهاز. يُرجى الانتظار...',
  },
  ro: {
    'Promocode.Active': 'Cod promoțional\nactivat',
    'Button.AlreadyPlacedCup': 'Paharul este deja așezat',
    'Button.CupIsNotDropped': 'Paharul nu a fost eliberat',
    'Message.WaitCup': 'Așteptați eliberarea paharului.',
    'Message.CupsAreGonePutYourOwnOne':
      'Așezați paharul pentru a începe prepararea sau apăsați Înapoi pentru rambursare.',
    'Error.TimeoutWaitingExternalGlass':
      'Timpul de așteptare pentru pahar a expirat. Vă vom restitui banii.',
    'Message.WaitPlease': 'Vă rugăm să așteptați.',
    'Message.MachineIsWashing': 'Aparatul se spală. Vă rugăm să așteptați...',
    'Text.done': 'Gata',
    'Text.ModalWindow_Title': 'Compoziție',
    'PromocodePanel.Header': 'Cod promoțional',
    'PromocodePanel.InputFieldPlaceHolder': 'Introduceți codul promoțional',
    'PromocodePanel.ValidationFailedHeader': 'Codul promoțional nu a fost găsit',
    'Text.CardCancel': 'Achiziție anulată',
    'Button.Pay': 'Plătește',
    'Button.CompositionDetailsOff': '<<< ÎNAPOI',
    'Message.MixerWash': 'Mixerul se spală. Vă rugăm să așteptați...',
  },
  uk: {
    'Promocode.Active': 'Промокод\nактивовано',
    'Button.AlreadyPlacedCup': 'Стакан уже встановлено',
    'Button.CupIsNotDropped': 'Стакан не видано',
    'Message.WaitCup': 'Зачекайте, поки буде видано стакан.',
    'Message.CupsAreGonePutYourOwnOne':
      'Поставте свій стакан, щоб почати приготування, або натисніть «Назад», щоб повернути кошти.',
    'Error.TimeoutWaitingExternalGlass':
      'Час очікування стакана минув. Ми повернемо вам кошти.',
    'Message.WaitPlease': 'Будь ласка, зачекайте.',
    'Message.MachineIsWashing': 'Апарат промивається. Будь ласка, зачекайте...',
    'Text.done': 'Готово',
    'Text.ModalWindow_Title': 'Склад',
    'PromocodePanel.Header': 'Промокод',
    'PromocodePanel.InputFieldPlaceHolder': 'Введіть промокод',
    'PromocodePanel.ValidationFailedHeader': 'Промокод не знайдено',
    'Text.CardCancel': 'Покупку скасовано',
  },
  no: {
    'Promocode.Active': 'Kampanjekode\naktivert',
    'Button.AlreadyPlacedCup': 'Koppen er allerede satt inn',
    'Button.CupIsNotDropped': 'Koppen ble ikke levert',
    'Message.WaitCup': 'Vent til koppen blir levert.',
    'Message.CupsAreGonePutYourOwnOne':
      'Sett inn din egen kopp for å starte tilberedningen, eller trykk Tilbake for å få pengene tilbake.',
    'Error.TimeoutWaitingExternalGlass':
      'Ventetiden for koppen er utløpt. Du får pengene tilbake.',
    'Message.WaitPlease': 'Vennligst vent.',
    'Message.MachineIsWashing': 'Maskinen rengjøres. Vennligst vent...',
    'Text.done': 'Ferdig',
    'Text.ModalWindow_Title': 'Innhold',
    'PromocodePanel.Header': 'Kampanjekode',
    'PromocodePanel.InputFieldPlaceHolder': 'Skriv inn kampanjekode',
    'PromocodePanel.ValidationFailedHeader': 'Fant ikke kampanjekoden',
    'Text.CardCancel': 'Kjøpet ble avbrutt',
    'Text.NoPrepBegin':
      'Beklager, det oppstod en ukjent feil.\nTilberedningen startet ikke. Du får pengene tilbake.',
    'Message.MixerWash': 'Mikseren rengjøres. Vennligst vent...',
    'Message.DoesntTakeCupError': 'Ta koppen.',
    'Message.NoCupInWindow': 'Plasser koppen i utleveringsåpningen.',
  },
  hu: {
    'Promocode.Active': 'Promóciós kód\naktiválva',
    'Button.AlreadyPlacedCup': 'A pohár már a helyén van',
    'Button.CupIsNotDropped': 'A gép nem adta ki a poharat',
    'Message.WaitCup': 'Várjon, amíg a gép kiadja a poharat.',
    'Message.CupsAreGonePutYourOwnOne':
      'Helyezze be a saját poharát az elkészítés megkezdéséhez, vagy nyomja meg a Vissza gombot a visszatérítéshez.',
    'Message.WaitPlease': 'Kérjük, várjon.',
    'Message.MachineIsWashing': 'A gép tisztítása folyamatban van. Kérjük, várjon...',
    'Text.done': 'Kész',
    'Text.ModalWindow_Title': 'Összetétel',
    'PromocodePanel.Header': 'Promóciós kód',
    'PromocodePanel.InputFieldPlaceHolder': 'Adja meg a promóciós kódot',
    'PromocodePanel.ValidationFailedHeader': 'A promóciós kód nem található',
    'Text.CardCancel': 'A vásárlás megszakítva',
  },
  sv: {
    'Promocode.Active': 'Kampanjkod\naktiverad',
    'Button.AlreadyPlacedCup': 'Koppen är redan på plats',
    'Button.CupIsNotDropped': 'Koppen matades inte ut',
    'Message.WaitCup': 'Vänta tills koppen matas ut.',
    'Message.CupsAreGonePutYourOwnOne':
      'Placera din egen kopp för att starta tillredningen eller tryck på Tillbaka för återbetalning.',
    'Error.TimeoutWaitingExternalGlass':
      'Tiden för att placera koppen har gått ut. Du får pengarna tillbaka.',
    'Message.WaitPlease': 'Vänta.',
    'Message.MachineIsWashing': 'Maskinen rengörs. Vänta...',
    'Text.done': 'Klart',
    'Text.ModalWindow_Title': 'Innehåll',
    'PromocodePanel.Header': 'Kampanjkod',
    'PromocodePanel.InputFieldPlaceHolder': 'Ange kampanjkod',
    'PromocodePanel.ValidationFailedHeader': 'Kampanjkoden hittades inte',
    'Text.CardCancel': 'Köpet avbröts',
  },
  cs: {
    'Promocode.Active': 'Promo kód\naktivován',
    'Message.CupsAreGonePutYourOwnOne':
      'Vložte vlastní kelímek a spusťte přípravu, nebo stiskněte Zpět a peníze vám vrátíme.',
    'Error.TimeoutWaitingExternalGlass':
      'Čas na vložení kelímku vypršel. Vrátíme vám peníze.',
    'Message.MachineIsWashing': 'Probíhá čištění automatu. Čekejte prosím...',
    'Text.ModalWindow_Title': 'Složení',
    'PromocodePanel.Header': 'Promo kód',
    'PromocodePanel.InputFieldPlaceHolder': 'Zadejte promo kód',
    'PromocodePanel.ValidationFailedHeader': 'Promo kód nebyl nalezen',
    'Text.CardCancel': 'Nákup byl zrušen',
    'Button.AlreadyPlacedCup': 'Kelímek je již vložen',
    'Button.CupIsNotDropped': 'Kelímek nebyl vydán',
    'Text.NoPrepBegin':
      'Omlouváme se, došlo k neznámé chybě.\nPříprava nebyla zahájena. Peníze vám vrátíme.',
    'Message.WaitCup': 'Počkejte, až automat vydá kelímek.',
  },
  lv: {
    'Promocode.Active': 'Promokods\naktivizēts',
    'Message.CupsAreGonePutYourOwnOne':
      'Ievietojiet savu glāzi, lai sāktu gatavošanu, vai nospiediet Atpakaļ, lai saņemtu naudas atmaksu.',
    'Error.TimeoutWaitingExternalGlass':
      'Glāzes gaidīšanas laiks ir beidzies. Mēs atmaksāsim naudu.',
    'Message.MachineIsWashing': 'Notiek automāta mazgāšana. Lūdzu, uzgaidiet...',
    'Text.ModalWindow_Title': 'Sastāvs',
    'PromocodePanel.Header': 'Promokods',
    'PromocodePanel.InputFieldPlaceHolder': 'Ievadiet promokodu',
    'PromocodePanel.ValidationFailedHeader': 'Promokods nav atrasts',
    'Text.CardCancel': 'Pirkums atcelts',
    'Message.NoCupInWindow': 'Lūdzu, ievietojiet glāzi izsniegšanas nodalījumā.',
  },
  et: {
    'Promocode.Active': 'Sooduskood\naktiveeritud',
    'Message.CupsAreGonePutYourOwnOne':
      'Asetage oma tops kohale, et alustada valmistamist, või vajutage tagasimakse saamiseks nuppu Tagasi.',
    'Error.TimeoutWaitingExternalGlass':
      'Topsi ooteaeg sai läbi. Tagastame teile raha.',
    'Text.ModalWindow_Title': 'Koostis',
    'PromocodePanel.Header': 'Sooduskood',
    'PromocodePanel.InputFieldPlaceHolder': 'Sisestage sooduskood',
    'PromocodePanel.ValidationFailedHeader': 'Sooduskoodi ei leitud',
    'Text.CardCancel': 'Ost tühistati',
    'Text.NoPrepBegin':
      'Vabandame, tekkis tundmatu viga.\nValmistamine ei alanud. Tagastame teile raha.',
  },
  ko: {
    'Promocode.Active': '프로모션 코드\n적용 완료',
    'PromocodePanel.Header': '프로모션 코드',
    'PromocodePanel.InputFieldPlaceHolder': '프로모션 코드 입력',
    'PromocodePanel.ValidationFailedHeader': '프로모션 코드를 찾을 수 없습니다',
    'Text.CardCancel': '구매가 취소되었습니다',
    'Button.CompositionDetailsOff': '<<< 뒤로',
  },
  hy: {
    'PromocodePanel.Header': 'Պրոմո կոդ',
    'PromocodePanel.InputFieldPlaceHolder': 'Մուտքագրեք պրոմո կոդը',
    'PromocodePanel.ValidationFailedHeader': 'Պրոմո կոդը չի գտնվել',
    'Text.CardCancel': 'Գնումը չեղարկվել է',
  },
  pt: {
    'Text.CardCancel': 'Compra cancelada',
  },
  sr: {
    'Text.CardCancel': 'Куповина је отказана',
  },
  ja: {
    'Promocode.Active': 'プロモーションコードを\n適用しました',
    'Button.AlreadyPlacedCup': 'カップはすでにセットされています',
    'Button.CupIsNotDropped': 'カップが排出されませんでした',
    'Text.pay_by_card': 'カードで支払う',
    'Message.WaitCup': 'カップが出てくるまでお待ちください。',
    'Message.CupsAreGonePutYourOwnOne':
      '調理を始めるにはお手持ちのカップを置いてください。返金する場合は「戻る」を押してください。',
    'Error.TimeoutWaitingExternalGlass':
      'カップの待機時間が終了しました。代金を返金します。',
    'Message.MixerWash': 'ミキサーを洗浄中です。お待ちください...',
    'Message.DoesntTakeCupError': 'カップをお取りください。',
    'Message.NoCupInWindow': 'カップを受け取り口に置いてください。',
    'Message.WaitPlease': 'お待ちください。',
    'Message.MachineIsWashing': 'マシンを洗浄中です。お待ちください...',
    'Text.done': '完了',
    'Text.ModalWindow_Title': '成分',
    'PromocodePanel.Header': 'プロモーションコード',
    'PromocodePanel.InputFieldPlaceHolder': 'プロモーションコードを入力',
    'PromocodePanel.ValidationFailedHeader': 'プロモーションコードが見つかりません',
    'Text.CardCancel': '購入をキャンセルしました',
    'Button.Pay': '支払う',
    'Button.EnterPromocode': 'プロモーションコードを入力',
    'Button.CompositionDetailsOn': '詳細 >>>',
    'Button.CompositionDetailsOff': '<<< 戻る',
    'Text.press_on_screen': '画面をタップしてください',
    'Text.NotEnoughMoney': '残高が不足しています。',
    'Text.NoPrepBegin':
      '申し訳ありません。エラーが発生しました。\n調理は開始されていません。代金を返金します。',
  },
};

const CORRECTIONS = new Set([
  'pl:Button.Pay',
  'pl:Text.NotEnoughMoney',
  'pl:Text.NoPrepBegin',
  'pl:Message.MixerWash',
  'ar:Button.Pay',
  'ar:Button.EnterPromocode',
  'ar:Text.NoPrepBegin',
  'ar:Message.MixerWash',
  'ar:Message.MachineIsWashing',
  'ro:Button.Pay',
  'ro:Button.CompositionDetailsOff',
  'ro:Message.MixerWash',
  'no:Text.NoPrepBegin',
  'no:Message.MixerWash',
  'no:Message.DoesntTakeCupError',
  'no:Message.NoCupInWindow',
  'cs:Button.AlreadyPlacedCup',
  'cs:Button.CupIsNotDropped',
  'cs:Text.NoPrepBegin',
  'cs:Message.WaitCup',
  'lv:Message.NoCupInWindow',
  'et:Text.NoPrepBegin',
  'ko:Button.CompositionDetailsOff',
  'ja:Button.Pay',
  'ja:Button.EnterPromocode',
  'ja:Button.CompositionDetailsOn',
  'ja:Button.CompositionDetailsOff',
  'ja:Text.press_on_screen',
  'ja:Text.NotEnoughMoney',
  'ja:Text.NoPrepBegin',
]);

const markupPattern =
  /<\/?(b|i|u|s|color|style|size|alpha|font|sprite|voffset)\b[^>]*>|\{\d+\}/;
const apply = process.argv.includes('--apply');
const configuredFilename =
  process.env.DATABASE_FILENAME || path.join('data', 'data.db');
const filename = path.resolve(process.cwd(), configuredFilename);
const db = new Database(filename);
db.pragma('foreign_keys = ON');

const languages = new Map(
  db.prepare('select id, code, name from languages where is_active = 1').all()
    .map((language) => [language.code, language]),
);
const translations = new Map(
  db.prepare(
    "select id, key from translations where audience = 'customer' and is_active is not 0",
  ).all().map((translation) => [translation.key, translation]),
);
const rootSets = new Map(
  db.prepare(`
    select l.code, s.id
    from translation_sets s
    join translation_sets_language_links sl on sl.translation_set_id = s.id
    join languages l on l.id = sl.language_id
    where s.is_root = 1 and s.is_active = 1 and l.is_active = 1
  `).all().map((set) => [set.code, set.id]),
);
const existingRows = db.prepare(`
  select esl.translation_set_id as set_id, etl.translation_id,
         e.id as entry_id, e.value
  from translation_entries e
  join translation_entries_translation_set_links esl
    on esl.translation_entry_id = e.id
  join translation_entries_translation_links etl
    on etl.translation_entry_id = e.id
`).all();
const existing = new Map(
  existingRows.map((row) => [`${row.set_id}:${row.translation_id}`, row]),
);

for (const [code, entries] of Object.entries(VALUES)) {
  if (!languages.has(code)) throw new Error(`Active language ${code} is missing.`);
  if (!rootSets.has(code)) throw new Error(`Active root pack for ${code} is missing.`);
  for (const [key, value] of Object.entries(entries)) {
    if (!translations.has(key)) throw new Error(`Customer key ${key} is missing.`);
    if (!value.trim()) throw new Error(`${code}:${key} has an empty value.`);
    if (markupPattern.test(value)) throw new Error(`${code}:${key} contains markup.`);
  }
}

const insertEntry = db.prepare(`
  insert into translation_entries (value, status, created_at, updated_at)
  values (?, 'approved', ?, ?)
`);
const insertLanguageLink = db.prepare(`
  insert into translation_entries_language_links
    (translation_entry_id, language_id, translation_entry_order)
  values (?, ?, 1)
`);
const insertTranslationLink = db.prepare(`
  insert into translation_entries_translation_links
    (translation_entry_id, translation_id, translation_entry_order)
  values (?, ?, 1)
`);
const insertSetLink = db.prepare(`
  insert into translation_entries_translation_set_links
    (translation_entry_id, translation_set_id, translation_entry_order)
  values (?, ?, 1)
`);
const updateEntry = db.prepare(`
  update translation_entries set value = ?, status = 'approved', updated_at = ?
  where id = ?
`);

const changes = { inserted: [], updated: [], preserved: [] };
const run = db.transaction(() => {
  const now = Date.now();
  for (const [code, entries] of Object.entries(VALUES)) {
    const language = languages.get(code);
    const setId = rootSets.get(code);
    for (const [key, value] of Object.entries(entries)) {
      const translation = translations.get(key);
      const mapKey = `${setId}:${translation.id}`;
      const current = existing.get(mapKey);
      const correctionKey = `${code}:${key}`;

      if (current) {
        if (CORRECTIONS.has(correctionKey) && current.value !== value) {
          if (apply) updateEntry.run(value, now, current.entry_id);
          changes.updated.push(correctionKey);
        } else {
          changes.preserved.push(correctionKey);
        }
        continue;
      }

      if (apply) {
        const entryId = Number(insertEntry.run(value, now, now).lastInsertRowid);
        insertLanguageLink.run(entryId, language.id);
        insertTranslationLink.run(entryId, translation.id);
        insertSetLink.run(entryId, setId);
      }
      changes.inserted.push(correctionKey);
    }
  }
});

run();

console.log(JSON.stringify({
  mode: apply ? 'applied' : 'dry-run',
  database: filename,
  inserted: changes.inserted.length,
  updated: changes.updated.length,
  preserved: changes.preserved.length,
  insertedByLanguage: Object.fromEntries(
    Object.keys(VALUES).map((code) => [
      code,
      changes.inserted.filter((item) => item.startsWith(`${code}:`)).length,
    ]),
  ),
}, null, 2));

db.close();
