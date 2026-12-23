# Dodajte izdelke v trgovino

Vsak artikel pod **Artikli** lahko prodajate v trgovini. Trgovina mu doda fotografije, opis in zalogo.

Cena, DDV in SKU vedno pridejo iz artikla, zato so enaki na računih, na blagajni in v trgovini.

## Poiščite artikel

Odprite **Trgovina** > **Izdelki**. Navedeni so vsi artikli, tisti v trgovini in tisti, ki niso. Ob artiklu pritisnite **Dodaj v trgovino**.

![Vsi artikli, pripravljeni za dodajanje v trgovino](https://cdn.rabbitpay.net/help/sl/dark/online-store/products/list.webp)

Če želite prodajati nekaj novega, to najprej dodajte pod **Artikli**. Glejte [Artikli](invoices/items).

## Opišite ga

Pod **Stran izdelka**:

- **Ime v trgovini** zamenja ime artikla samo v trgovini. Računi in potrdila obdržijo ime artikla.
- **Kratek povzetek** je eden ali dva stavka na karticah izdelkov.
- **Opis** je dolgo besedilo na strani izdelka, napisano v Markdownu. Predogled ob njem pokaže, kako je videti.

![Besedilo izdelka](https://cdn.rabbitpay.net/help/sl/dark/online-store/products/content.webp)

Če ima trgovina več jezikov, ima vsak svoj zavihek. Glejte [Prevodi](online-store/translations).

## Vidnost, cena in zaloga

Na desni:

- **Kje se prodaja**: **V trgovini** pokaže izdelek kupcem. **Samo vdelano** ga prodaja samo prek gumba za nakup na vaši spletni strani, glejte [Prodaja na vaši spletni strani](online-store/products#prodaja-na-vasi-spletni-strani). **Skrito** ga umakne iz prodaje, ne da bi kaj izgubili.
- **Izpostavi na domači strani** ga postavi na domačo stran.
- **Kategorija** in **Spletni naslov**.
- **Prejšnja cena** pokaže prečrtano starejšo ceno ob pravi.
- **Spremljaj zalogo** s **Količino na zalogi** ustavi prodajo, ko izdelka zmanjka. **Prodajaj tudi, ko ni zaloge** namesto tega sprejema prednaročila, **Pričakovana dobava** pa kupcem pove, kdaj bo spet na voljo.
- **Uporabi lasten čas priprave**, če ta izdelek potrebuje več časa kot ostali.

![Vidnost, cena in zaloga izdelka](https://cdn.rabbitpay.net/help/sl/dark/online-store/products/side.webp)

Pritisnite **Dodaj v trgovino**.

Artikli, ki prodajajo licenčne ključe, zalogo vzamejo iz ključev. Artikli v [zalogi](inventory) jo vzamejo iz skladišča.

## Fotografije

Ko je izdelek v trgovini, pritisnite **+ Dodaj fotografije**. Do 12 fotografij na izdelek. Prva je glavna in je prikazana na karticah. Fotografije premikate s puščicami, vsako pa opišite za ljudi, ki uporabljajo bralnik zaslona.

![Dve fotografiji plakata](https://cdn.rabbitpay.net/help/sl/dark/online-store/products/images.webp)

## Specifikacije

Dodajte specifikacije, na primer **Velikost** **A3**. Na strani izdelka so prikazane kot tabela, kupci pa po njih filtrirajo izdelke na straneh kategorij.

![Specifikacije izdelka](https://cdn.rabbitpay.net/help/sl/dark/online-store/products/attributes.webp)

Po vsaki spremembi pritisnite **Shrani**.

## Možnosti in različice

Za izdelek v več barvah ali velikostih potrebujete samo en artikel. Pod **Možnosti** pritisnite **+ Dodaj možnost**, jo poimenujte, na primer **Barva**, in vnesite njene vrednosti, ločene z vejicami, na primer `Črna, Bela`. Dodate lahko do 3 možnosti, na primer **Velikost** z `S, M, L, XL`.

RabbitPay ustvari različico za vsako kombinacijo, zato ti dve možnosti ustvarita 8 različic. Vsaka različica dobi svojo šifro, sestavljeno iz šifre artikla, na primer `MAJICA-CRNA-M`. Ceno pustite prazno, da velja cena artikla, ali vnesite drugo neto ceno. Za vsako različico vnesite zalogo ali pa jo pustite prazno, da se prodaja brez omejitve.

Pritisnite **Shrani**. Kupci nato pred nakupom izberejo vsako možnost na strani izdelka in v vdelani blagajni. Cena, zaloga in fotografije se spremenijo z njihovo izbiro, račun pa navede različico, na primer `Majica (Črna, M)`.

Fotografijo povežite z vrednostjo možnosti pod fotografijo, na primer **Barva: Črna**. Kupci, ki izberejo črno, te fotografije vidijo prve. Fotografije za **Vse različice** so vedno prikazane. Običajno zadostuje ena fotografija za vsako barvo.

Različice so shranjene kot samostojni artikli, zato jih računi, zaloga in poročila štejejo vsako posebej. Pod **Artikli** niso navedene. Ime, ceno ali DDV spremenite na glavnem artiklu in vse različice mu sledijo. Odstranitev vrednosti umakne njene različice iz prodaje, že oddana naročila pa jih obdržijo.

Možnosti niso na voljo za licenčne ključe, artikle, ki dostavljajo ključe, ali artikle v zalogi.

## Vsi izdelki na enem mestu

Seznam filtrirajte po **Naprodaj**, po kategoriji ali z iskanjem. Seznam kaže ceno, ki jo plača kupec, zalogo in ali je izdelek izpostavljen.

![Izdelki v trgovini](https://cdn.rabbitpay.net/help/sl/dark/online-store/products/published.webp)

## Prodaja na vaši spletni strani

Izdelek lahko prodajate na svoji spletni strani z gumbom za nakup, ki odpre blagajno nad vašo stranjo. Kupci vaše strani ne zapustijo, vse ostalo pa deluje kot v trgovini: cene z DDV, kuponi, zaloga, vaši pogoji in e-pošta s ključi.

1. Odprite **Trgovina** > **Nastavitve** in pod **Strani, ki lahko vdelajo trgovino** dodajte svojo stran, na primer `https://example.com`. Pritisnite **Shrani**.
2. Odprite izdelek in pod **Kje se prodaja** izberite **Samo vdelano**, če ne sme biti viden v trgovini, ali pustite **V trgovini**, da ga prodajate na obeh mestih. Pritisnite **Shrani**.
3. Pritisnite **Kopiraj kodo za vdelavo** in kodo prilepite na mesto na svoji strani, kjer naj bo gumb.

Kupci svoj e-poštni naslov potrdijo s 6-mestno kodo namesto s povezavo, zato blagajna ostane odprta. Plačila s kartico in PayPal se odprejo v novem zavihku, blagajna pa se sama posodobi, ko plačilo prispe.

Pri izdelku z možnostmi jih kupci izberejo na blagajni. Da se takoj odpre ena različica, dodajte `data-rabbitpay-variant` z njeno šifro, na primer `data-rabbitpay-variant="MAJICA-CRNA-M"`.

Blagajna uporablja barvno shemo trgovine. Da se ujema s temno ali svetlo stranjo, v kopirano kodo dodajte `data-rabbitpay-theme="dark"` ali `data-rabbitpay-theme="light"`, ali `auto`, da sledi napravi kupca.
