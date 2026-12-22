import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import {
  JsonLd,
  helpArticleBreadcrumb,
  helpArticleBreadcrumbItems,
} from "@/components/json-ld";
import { Breadcrumbs } from "@/components/marketing/breadcrumbs";
import { helpArticleMetadata } from "@/lib/help/metadata";
import { HelpArticleJsonLd } from "@/components/help/article-json-ld";
import { HelpArticleUpdatedAt } from "@/components/help/article-updated-at";
import { RelatedHelpArticles } from "@/components/help/related-articles";
import { AppScreenshot } from "@/components/marketing/app-screenshot";

export const metadata = helpArticleMetadata("come-collegare-ade");

export default function ComeCollegareAde() {
  return (
    <section className="px-4 py-16">
      <JsonLd
        data={helpArticleBreadcrumb(
          "come-collegare-ade",
          "Collegare l'Agenzia delle Entrate",
        )}
      />
      <HelpArticleJsonLd slug="come-collegare-ade" />
      <article className="mx-auto max-w-3xl">
        <Breadcrumbs
          items={helpArticleBreadcrumbItems(
            "come-collegare-ade",
            "Collegare l'Agenzia delle Entrate",
          )}
        />

        {/* ─── Intestazione ─── */}
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-extrabold tracking-tight">
            Come collegare ScontrinoZero all&apos;Agenzia delle Entrate
          </h1>
          <Badge variant="secondary">Fiscalizzazione</Badge>
        </div>
        <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
          Prima di emettere scontrini elettronici devi collegare ScontrinoZero
          al portale <strong>Fatture e Corrispettivi</strong> dell&apos;Agenzia
          delle Entrate. Puoi usare le <strong>credenziali Fisconline</strong>{" "}
          del titolare dell&apos;attività (questa guida) oppure la{" "}
          <strong>CIE</strong> tramite l&apos;app CIE ID (
          <Link
            href="/help/collegare-ade-con-cie"
            className="text-primary hover:underline"
          >
            guida dedicata
          </Link>
          ). In entrambi i casi si completa in circa 5 minuti.
        </p>
        <HelpArticleUpdatedAt slug="come-collegare-ade" />
        <figure className="mt-6">
          <AppScreenshot
            src="/screenshots/impostazioni-attivita.png"
            alt="Schermata Impostazioni con la sezione Credenziali AdE e il pulsante Verifica connessione"
            width={900}
            height={1860}
            sizes="(min-width: 768px) 240px, 65vw"
            className="mx-auto max-w-[240px]"
          />
          <figcaption className="text-muted-foreground mt-2 text-center text-xs">
            Impostazioni → Credenziali AdE: collega le credenziali e verifica la
            connessione.
          </figcaption>
        </figure>

        {/* ─── Fisconline o CIE ─── */}
        <div className="bg-muted/50 mt-6 rounded-md p-4 text-sm">
          <p className="font-medium">Fisconline o CIE?</p>
          <p className="text-muted-foreground mt-1 leading-relaxed">
            {
              "Dal 1° marzo 2021 (DL 76/2020) le credenziali Fisconline vengono rilasciate solo a "
            }
            <strong>titolari di partita IVA attiva</strong>
            {
              " o a soggetti già autorizzati a operare per conto di società, enti o professionisti. Se non hai Fisconline ma accedi all'AdE con la "
            }
            <strong>CIE</strong>
            {
              ", puoi collegare ScontrinoZero anche con la Carta d'Identità Elettronica tramite l'app CIE ID: vedi la "
            }
            <Link
              href="/help/collegare-ade-con-cie"
              className="text-primary hover:underline"
            >
              guida al collegamento con CIE
            </Link>
            {". Il metodo SPID non è ancora disponibile nell'app."}
          </p>
        </div>

        {/* ─── Più partite IVA sullo stesso accesso ─── */}
        <div className="bg-muted/50 mt-4 rounded-md p-4 text-sm">
          <p className="font-medium">Se il tuo accesso ha più partite IVA</p>
          <p className="text-muted-foreground mt-1 leading-relaxed">
            {
              "Capita a chi ne ha più d'una intestata e a chi è incaricato a operare per conto di una o più società: dopo la verifica, ScontrinoZero ti mostra l'elenco e ti chiede su quale vuoi emettere gli scontrini. È lo stesso passaggio che il portale dell'Agenzia chiama «utenza di lavoro». "
            }
            <strong>La scelta non è modificabile</strong>
            {
              ": da quel momento l'account è legato a quella partita IVA, e per gestirne un'altra serve un account separato. Il dettaglio è in "
            }
            <Link
              href="/help/errori-ade"
              className="text-primary hover:underline"
            >
              errori comuni di accesso AdE
            </Link>
            {"."}
          </p>
        </div>

        {/* ─── Prerequisiti ─── */}
        <h2 className="mt-10 text-xl font-semibold">
          Prima di iniziare: cosa ti serve
        </h2>
        <ul className="text-muted-foreground mt-3 list-disc space-y-1 pl-5 text-sm leading-relaxed">
          <li>
            <strong>Credenziali Fisconline</strong> attive (codice fiscale,
            password e PIN). Non le hai ancora?{" "}
            <Link
              href="/help/credenziali-fisconline"
              className="text-primary hover:underline"
            >
              Leggi prima questa guida
            </Link>
            . In alternativa puoi collegarti con la{" "}
            <Link
              href="/help/collegare-ade-con-cie"
              className="text-primary hover:underline"
            >
              CIE tramite l&apos;app CIE ID
            </Link>
            .
          </li>
          <li>
            Account ScontrinoZero con i dati dell&apos;attività già inseriti
            (primo passo del wizard di onboarding): la partita IVA non la scrivi
            tu, la recuperiamo dall&apos;Agenzia delle Entrate quando verifichi
            il collegamento.
          </li>
          <li>
            Usare <strong>credenziali personali</strong> con cui puoi operare
            per l&apos;attività: le tue se sei il titolare, oppure, per una
            società, quelle del legale rappresentante o di una persona che lui
            ha nominato gestore o operatore incaricato della società.
          </li>
        </ul>

        {/* ─── Passaggi ─── */}
        <h2 className="mt-10 text-xl font-semibold">
          Passaggio 1 — Apri la sezione Credenziali AdE
        </h2>
        <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
          Dalla dashboard di ScontrinoZero vai su{" "}
          <strong>Impostazioni → Credenziali AdE</strong>. Su desktop trovi
          Impostazioni nel menu in alto, su mobile è l&apos;icona a forma di
          ingranaggio in alto a destra; Credenziali AdE è la seconda card della
          pagina, subito sotto Attività.
        </p>

        <h2 className="mt-10 text-xl font-semibold">
          Passaggio 2 — Inserisci le credenziali Fisconline
        </h2>
        <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
          Nel modulo <strong>Modifica credenziali AdE</strong>, con il metodo
          Fisconline selezionato, trovi tre campi:
        </p>
        <ul className="text-muted-foreground mt-3 list-disc space-y-1 pl-5 text-sm leading-relaxed">
          <li>
            <strong>Codice fiscale</strong> — il tuo codice fiscale personale
            (16 caratteri). Per una società si usa il codice fiscale personale
            di chi opera per la società sul portale (legale rappresentante o
            incaricato), non la partita IVA.
          </li>
          <li>
            <strong>Password Fisconline</strong> — la password che hai scelto al
            primo accesso al portale AdE. Scade ogni 90 giorni, quindi se non
            accedi da un po&apos; potrebbe essere da rinnovare.
          </li>
          <li>
            <strong>PIN Fisconline</strong> — il codice di{" "}
            <strong>10 cifre</strong>
            {
              " assegnato dall'Agenzia (con la richiesta online le prime 4 cifre compaiono subito a video e le ultime 6 arrivano per posta; allo sportello ricevi subito la prima parte e prelevi la seconda dal sito). Il PIN è fisso: non scade e non si cambia."
            }
          </li>
        </ul>
        <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
          Le credenziali vengono cifrate con tecnologia a livello bancario
          (AES-256-GCM) prima di essere salvate e non sono mai visibili in
          chiaro, nemmeno al team di ScontrinoZero.
        </p>

        <h2 className="mt-10 text-xl font-semibold">
          Passaggio 3 — Verifica la connessione
        </h2>
        <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
          Clicca su <strong>Verifica connessione</strong>. ScontrinoZero esegue
          un login di prova al portale AdE usando le credenziali appena salvate
          e mostra uno di questi esiti:
        </p>
        <ul className="text-muted-foreground mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed">
          <li>
            <strong>Connessione verificata</strong> — le credenziali sono
            corrette. Puoi iniziare a emettere scontrini.
          </li>
          <li>
            {"«"}
            <strong>
              Credenziali Fisconline non valide. Verifica codice fiscale,
              password e PIN.
            </strong>
            {
              "» — il portale AdE ha rifiutato i dati inseriti. Se invece il messaggio dice che l'utenza è bloccata o che il portale non è raggiungibile o non risponde, oppure si apre la finestra per cambiare la password, la causa è un'altra: trovi i casi più comuni nella sezione successiva e nella "
            }
            <Link
              href="/help/errori-ade"
              className="text-primary hover:underline"
            >
              guida agli errori di accesso AdE
            </Link>
            {"."}
          </li>
        </ul>

        {/* ─── Cosa controllare se la verifica fallisce ─── */}
        <h2 className="mt-10 text-xl font-semibold">
          Se la verifica fallisce: cosa controllare
        </h2>
        <div className="mt-3 space-y-4">
          <div>
            <p className="text-sm font-medium">
              La password Fisconline è scaduta
            </p>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              {
                "È la causa più frequente: la password Fisconline scade ogni 90 giorni. In "
              }
              <strong>Impostazioni → Credenziali AdE</strong>
              {" premi "}
              <strong>Verifica connessione</strong>
              {
                ": si apre una finestra in cui inserire la vecchia password e sceglierne una nuova, che ScontrinoZero aggiorna anche sul portale AdE. "
              }
              <a
                href="/help/credenziali-fisconline"
                className="text-primary hover:underline"
              >
                Cosa fare se non ricordi la vecchia password
              </a>
            </p>
          </div>
          <div>
            <p className="text-sm font-medium">
              Il PIN non è completo (hai solo le prime 4 cifre)
            </p>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              Il PIN Fisconline è di 10 cifre: con la richiesta online le prime
              4 compaiono subito a video, le ultime 6 arrivano per posta entro
              15 giorni dalla richiesta. Finché non hai ricevuto la parte
              postale il PIN è incompleto e il login fallisce. Se la lettera non
              arriva, puoi chiederne la ristampa dall&apos;area riservata AdE
              (con SPID, CIE o CNS) oppure presso un qualsiasi ufficio
              territoriale AdE.
            </p>
          </div>
          <div>
            <p className="text-sm font-medium">
              {"«"}Accesso non autorizzato{"» / «"}Utente non abilitato{"»"}
            </p>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              {"Verifica che il codice fiscale inserito sia quello del "}
              <strong>titolare dell&apos;esercizio</strong>
              {
                " (per una società, del legale rappresentante o della persona che lui ha nominato gestore o operatore incaricato), non quello di un commercialista che opera con una delega. ScontrinoZero usa le credenziali per operare sul portale "
              }
              <em>Fatture e Corrispettivi</em>
              {
                " e richiede che l'utente sia abilitato a operare in quella sezione per conto dell'attività."
              }
            </p>
          </div>
          <div>
            <p className="text-sm font-medium">Attività non registrata</p>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              Se la tua P.IVA è stata aperta di recente, potrebbero servire
              alcuni giorni lavorativi prima che risulti abilitata sul portale
              Fatture e Corrispettivi. Se il problema persiste dopo qualche
              giorno, contatta l&apos;Agenzia delle Entrate per verificare
              l&apos;abilitazione.
            </p>
          </div>
          <div>
            <p className="text-sm font-medium">
              Servizio AdE temporaneamente non disponibile
            </p>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              Il portale dell&apos;Agenzia può essere in manutenzione o
              sovraccarico. Riprova tra qualche minuto prima di assumere che ci
              sia un problema con le tue credenziali.
            </p>
          </div>
          <div>
            <p className="text-sm font-medium">
              Il collegamento funzionava e ora non va più
            </p>
            <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
              Nella quasi totalità dei casi è la{" "}
              <strong>password scaduta</strong>
              {
                " (il rinnovo trimestrale obbligatorio ogni 90 giorni). Cambiala da ScontrinoZero con Verifica connessione, come spiegato sopra: codice fiscale e PIN restano invariati."
              }
            </p>
          </div>
        </div>

        {/* ─── Supporto ─── */}
        <h2 className="mt-10 text-xl font-semibold">
          Se non riesci comunque ad accedere
        </h2>
        <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
          {
            "Per problemi con le credenziali AdE puoi contattare il numero verde "
          }
          <strong>800 90 96 96</strong>
          {
            " (gratuito da telefono fisso, lun–ven 9–17) oppure recarti a un ufficio territoriale dell'Agenzia delle Entrate. Per problemi con ScontrinoZero scrivici a "
          }
          <a
            href="mailto:info@scontrinozero.it"
            className="text-primary hover:underline"
          >
            info@scontrinozero.it
          </a>
          {"."}
        </p>
        <RelatedHelpArticles slug="come-collegare-ade" />

        {/* ─── Footer articolo ─── */}
        <div className="border-border mt-12 border-t pt-6">
          <p className="text-muted-foreground text-xs">
            {"Hai trovato un errore in questa guida? "}
            <a
              href="mailto:info@scontrinozero.it"
              className="text-primary hover:underline"
            >
              Segnalacelo
            </a>
            {"."}
          </p>
        </div>
      </article>
    </section>
  );
}
