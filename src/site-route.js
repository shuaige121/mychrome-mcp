/**
 * ROUTE9 (problems-20261101/contracts-batch9.md ROUTE9 and "Plan-review amendments r1" 2–6): which browser tool an agent
 * uses for a site, decided by code. `site_route {url, need?, report?}` reads no page, takes no input lock and calls no
 * Chrome or native helper; its only write is the finite evidence record below (src/index.js answers it right after
 * admission, siteRouteCall).
 *
 * The key (amendment 3, no guessing): the registrable domain (eTLD+1) only under a ROOT of the built-in public-suffix
 * snapshot, which holds every rule (ICANN and private) of the Public Suffix List under each root, so the answer there is
 * the PSL's own; a ZONE (a registrable name holding many tenant suffixes) and any host under no root key by the full
 * hostname, so two sites are never merged: the key is the PSL's or finer, never coarser. IP addresses and localhost key
 * as themselves. The snapshot is the PSL of tldts 7.4.11 (a dev dependency); test/site-route.test.mjs re-derives it from
 * the installed copy and fails on any difference.
 *
 * The decision (amendment 2, first match wins):
 *   0 need "user_page" (the user's open page or own Chrome)              → mychrome
 *   1 the user's rule for the key (settings siteRoutes, the panel)       → its use (+ profileHint)
 *   1b the key is on BOT_HOSTILE (sites that block automation; owner 2026-11-10) → mychrome
 *   2 a saved site script for the origin (the STORE8 store, if present)  → mychrome (+ script)
 *   3 "blocked" seen within 30 days                                      → mychrome
 *   4 need "login", or "login_required" seen within 30 days              → mychrome
 *   5 "worked_headless" within 30 days                                   → headless (a blocked one within 30 days won at 3,
 *                                                                          so it is always the newer)
 *   6 otherwise                                                          → headless (owner 2026-11-10: not on the list →
 *                                                                          the agent works headless in the background)
 * `fallback` lists the tools after `use` in ladder order (fetch, headless, mychrome): the next one when the agent does not
 * have `use` in its session.
 *
 * Evidence (amendment 5 B2): <settings dir>/site-evidence.json, 0600, written atomically under a PID-verified lock:
 * {version: 1, sites: {<key>: {<kind>: {at, count}}}}: the key, the kind, when it was last seen, how often. No URL, path,
 * query, title or account. At most EVIDENCE_MAX_KEYS keys (the least recently seen go first) and EVIDENCE_KEEP_DAYS days.
 * r1 (A1): a key is a host name and may be `__proto__`, `constructor` or `prototype`: every dictionary keyed by one has no
 * prototype (Object.create(null)), and every read of a parsed or passed-in object is an own-property read (`own`).
 */
import { closeSync, constants as FS, fstatSync, mkdirSync, openSync, readFileSync, readlinkSync, renameSync, symlinkSync,
  unlinkSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const USES = Object.freeze(['mychrome', 'headless', 'fetch']);
export const NEEDS = Object.freeze(['user_page', 'login', 'public']);
export const KINDS = Object.freeze(['blocked', 'login_required', 'worked_headless']);
export const REASONS = Object.freeze(['user_page', 'user_rule', 'bot_hostile', 'saved_script', 'blocked_seen', 'login_needed',
  'login_seen', 'headless_worked', 'default_headless']);
/**
 * Sites that block or police automation (owner 2026-11-10: 「linkedin，propertyguru，commercal guru，Facebook，ins等等禁止机器人
 * 上来干任何活，检测脚本行为的…agent自动就选择用mychrome」): their keys always route to MyChrome unless the user's own rule
 * says otherwise. Keys as hostKey() derives them (eTLD+1).
 */
export const BOT_HOSTILE = Object.freeze(['linkedin.com', 'propertyguru.com.sg', 'commercialguru.com.sg', 'facebook.com',
  'instagram.com', 'x.com', 'twitter.com', 'threads.net', 'threads.com', 'tiktok.com', 'xiaohongshu.com',
  // HOSTILE1 (owner 2026-11-19: 「把这些网站加进去白名单」; sources: docs/research/bot-hostile-sites-2026-11-19.md): public pages
  // that block a headless browser, or login-gated content whose terms penalise automated use of the account.
  'chatgpt.com', 'claude.ai', 'dianping.com', 'discord.com', 'douyin.com', 'etsy.com', 'glassdoor.com', 'indeed.com',
  'jd.com', 'kuaishou.com', 'lazada.sg', 'midjourney.com', 'perplexity.ai', 'pinduoduo.com', 'reddit.com', 'shopee.sg',
  'skyscanner.com.sg', 'skyscanner.net', 'suno.com', 'taobao.com', 'temu.com', 'tmall.com', 'tripadvisor.com',
  'tripadvisor.com.sg', 'weibo.com', 'whatsapp.com', 'yangkeduo.com', 'yelp.com', 'zhihu.com', 'zhipin.com', 'zillow.com']);
export const LADDER = Object.freeze(['fetch', 'headless', 'mychrome']);
export const DECIDE_DAYS = 30, EVIDENCE_KEEP_DAYS = 90, EVIDENCE_MAX_KEYS = 2000, URL_MAX = 2048, SCRIPTS_MS = 2000;
const DAY = 86_400_000;
/** r1 (A1): an own property of `o`, or undefined (never an inherited one). */
const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
const dict = () => Object.create(null);
/** The three-way rule of the unknown case (≤ 200 characters). */
export const RULE_TEXT = 'Public page or API: fetch. JavaScript page without login: headless. ' +
  'Needs the user\'s login or blocks automation (403/429, challenge): mychrome.';

/* ------------------------------------------------------------------ the key */

/* One line per root: `<root>: <rule> …`, each rule relative to its root (`*.`: a wildcard rule). The PSL has no exception
 * rule under these roots (the test checks). Generated from the installed tldts; the test prints the block on a difference. */
const PSL_SNAPSHOT = `
com: *.001.test.code-builder-stg.platform.salesforce *.0emm *.aivencloud *.atlassian-3p *.atlassian-3p-us-gov-mod
com: *.atlassian-isolated-3p *.auiusercontent *.awsapprunner *.builder.code *.cursorusercontent *.customer-oci
com: *.dev-builder.code *.dev.adobeaemcloud *.devinapps *.digitaloceanspaces *.linodeobjects *.lutrausercontent
com: *.metaaiusercontent *.nodebalancer.linode *.oaiusercontent *.oci.customer-oci *.ocp.customer-oci
com: *.ocs.customer-oci *.oraclecloudapps *.oraclegovcloudapps *.paywhirl *.qualyhqpartner *.qualyhqportal
com: *.quipelements *.r.appspot *.services.clever-cloud *.stg-builder.code *.vultrobjects 180r 1cooldns 1kapp
com: 3utilities 4u a2hosted abrdns adobeaemcloud af-south-1.elasticbeanstalk africa aliases121 alibabacloudcs
com: alpha-myqnapcloud amplifyapp ap-east-1.elasticbeanstalk ap-northeast-1.elasticbeanstalk
com: ap-northeast-2.elasticbeanstalk ap-northeast-3.elasticbeanstalk ap-south-1.elasticbeanstalk
com: ap-southeast-1.elasticbeanstalk ap-southeast-2.elasticbeanstalk ap-southeast-3.elasticbeanstalk
com: ap-southeast-5.elasticbeanstalk ap-southeast-7.elasticbeanstalk app.render appchizi applinzi apps-1and1
com: apps.fbsbx appspacehosted appspaceusercontent appspot atmeta authgear-staging authgearapps awsapps
com: awsglobalaccelerator balena-devices barsycenter barsyonline base44-sandbox blogdns blogspot blogsyte boutir
com: bplaced br builtwithdark bumbleshrimp ca-central-1.elasticbeanstalk cafjs canva-apps canva-hosted-embed canvacode
com: cdn77-storage cechire cf-ipfs ciscofreak claudeusercontent cloud.nospamproxy cloudflare-ipfs cn co codespot
com: cprapid cpserver damnserver dattolocal dattorelay dattoweb ddnsfree ddnsgeek ddnsguru ddnsking de demo.datadetect
com: demo.jelastic deployagent deus-canvas dev-myqnapcloud dev.project-study discordsays discordsez ditchyourip dnsabr
com: dnsalias dnsdojo dnsiskinky doesntexist dojin dontexist doomdns dopaas drayddns dreamhosters drive-platform
com: dsmynas durumis dyn-o-saur dynalias dyndns-at-home dyndns-at-work dyndns-blog dyndns-free dyndns-home dyndns-ip
com: dyndns-mail dyndns-office dyndns-pics dyndns-remote dyndns-server dyndns-web dyndns-wiki dyndns-work dynns
com: dynuddns dynuhosting elasticbeanstalk encoreapi est-a-la-maison est-a-la-masion est-le-patron est-mon-blogueur eu
com: eu-central-1.elasticbeanstalk eu-north-1.elasticbeanstalk eu-south-1.elasticbeanstalk eu-south-2.elasticbeanstalk
com: eu-west-1.elasticbeanstalk eu-west-2.elasticbeanstalk eu-west-3.elasticbeanstalk eu.meteorapp eu.pythonanywhere
com: eu1-plenit familyds fastly-edge fastly-terrarium fastvps-server firebaseapp firewall-gateway fldrv forgeblocks
com: frame.claudeusercontent framercanvas freebox-os freeboxos freemyip from-ak from-al from-ar from-ca from-ct
com: from-dc from-de from-fl from-ga from-hi from-ia from-id from-il from-in from-ks from-ky from-ma from-md from-mi
com: from-mn from-mo from-ms from-mt from-nc from-nd from-ne from-nh from-nj from-nm from-nv from-oh from-ok from-or
com: from-pa from-pr from-ri from-sc from-sd from-tn from-tx from-ut from-va from-vt from-wa from-wi from-wv from-wy
com: geekgalaxy gentapps gentlentapis getmyip giize githubusercontent gleeze googleapis googlecode gotdns gotpantheon
com: gr grayjayleagues hatenablog hatenadiary health-carereform hercules-app hercules-dev herokuapp hk hobby-site
com: homelinux homesecuritymac homesecuritypc homeunix hostedpi hotelwithflight iamallama
com: il-central-1.elasticbeanstalk instance.datadetect ip-ddns ip.linodeusercontent is-a-anarchist is-a-blogger
com: is-a-bookkeeper is-a-bulls-fan is-a-caterer is-a-chef is-a-conservative is-a-cpa is-a-cubicle-slave is-a-democrat
com: is-a-designer is-a-doctor is-a-financialadvisor is-a-geek is-a-green is-a-guru is-a-hard-worker is-a-hunter
com: is-a-landscaper is-a-lawyer is-a-liberal is-a-libertarian is-a-llama is-a-musician is-a-nascarfan is-a-nurse
com: is-a-painter is-a-personaltrainer is-a-photographer is-a-player is-a-republican is-a-rockstar is-a-socialist
com: is-a-student is-a-teacher is-a-techie is-a-therapist is-an-accountant is-an-actor is-an-actress is-an-anarchist
com: is-an-artist is-an-engineer is-an-entertainer is-certified is-gone is-into-anime is-into-cars is-into-cartoons
com: is-into-games is-leet is-not-certified is-slick is-uberleet is-with-theband isa-geek isa-hockeynut
com: issmarterthanyou it jcloud-ver-jpc.ik-server jcloud.ik-server jdevcloud jed.wafaicloud jpn js.wpenginepowered
com: kasserver kozow la1-plenit ladesk likes-pie likescandy live-website localtonet logoip loseyourip lovableproject
com: lpusercontent magicpatternsapp me-central-1.elasticbeanstalk me-south-1.elasticbeanstalk media.strapiapp
com: members.linode messwithdns meteorapp mex miniserver mochausercontent modelscape mwcloudnonprod myactivedirectory
com: myasustor mycloudnas mydatto mydbserver mydobiss myiphost mynascloud myqnapcloud mysecuritycamera myshopblocks
com: myshopify myspreadshop mytabit mytuleap myvnc neat-url net-freaks nfshost o365.cloud.nospamproxy on-aptible
com: on-forge on-vapor onrender onthewifi ooguy operaunite orsites outsystemscloud ownprovider paas.hosted-by-previder
com: paas.massivegrid pages.wiardweb pagespeedmobilizer pgfog pivohosting pixolino playstation-cloud pleskns
com: point2this polyspace postman-echo preview.emergentagent pro.typeform pythonanywhere qa2 qbuser qualifioapp
com: quicksytes rackmaze rag-cloud-ch.hosteur rag-cloud.hosteur readthedocs-hosted remotewd reservd rhcloud rice-labs
com: routingthecloud ru ryd.wafaicloud sa sa-east-1.elasticbeanstalk sakuratan sakuraweb same-app same-preview
com: saves-the-whales scrysec securitytactics selfip sells-for-less sells-for-u servebbs servebeer servecounterstrike
com: serveexchange serveftp servegame servehalflife servehttp servehumour serveirc servemp3 servep2p servepics
com: servequake servesarcasm shopitsite siiites simple-url simplesite sinaapp site.tb-hosting smushcdn space-to-rent
com: stackhero-network static.observableusercontent strapiapp streak-link streaklinks streakusercontent streamlitapp
com: stufftoread subsc-pay taveusercontent teaches-yoga temp-dns theworkpc thingdustdata townnews-staging try-snowplow
com: trycloudflare tuleap-partners u2-local.xnbay u2.xnbay uk unusualperson upsunapp us us-east-1.elasticbeanstalk
com: us-east-2.elasticbeanstalk us-gov-east-1.elasticbeanstalk us-gov-west-1.elasticbeanstalk
com: us-west-1.elasticbeanstalk us-west-2.elasticbeanstalk us1-plenit vipsinaapp vivenushop w-corp-staticblitz
com: w-credentialless-staticblitz w-staticblitz wafflecell webadorsite webspace-host wiredbladehosting withgoogle
com: withyoutube wixsite wixstudio woltlab-demo workisboring wpdevcloud wpenginepowered wphostedmail wpmucdn
com: writesthisblog x0 xen.prgmr xnbay xtooldevice yolasite za
net: *.c.ts *.hosting.ovh *.icp *.localto *.webpaas.ovh 1.azurestaticapps 2.azurestaticapps 3.azurestaticapps
net: 4.azurestaticapps 5.azurestaticapps 6.azurestaticapps 7.azurestaticapps adobeaemcloud adobeio-static
net: adobeioruntime akadns akamai akamai-staging akamaiedge akamaiedge-staging akamaihd akamaihd-staging akamaiorigin
net: akamaiorigin-staging akamaized akamaized-staging alwaysdata apps-1and1 appudo at-band-camp atl.jelastic.vps-host
net: azure-api azure-mobile azureedge azurefd azurestaticapps azurewebsites barsy blackbaudcdn blob.core.usgovcloudapi
net: blob.core.windows blogdns boomla botdash bounceme bplaced broke-it buyshouses casacam cdn-edges cdn.cloudflare
net: cdn.cloudflareanycast cdn.cloudflarecn cdn.cloudflareglobal cdn.prod.atlassian-dev cdn77-ssl
net: centralus.azurestaticapps channelsdvr clickrising cloudaccess cloudapp cloudflare cloudfront cloudfunctions
net: cloudjiffy cloudycluster community-pro ctfcloud dattolocal ddns ddns-ip de5 debian definima deno dns-cloud
net: dns-dynamic dnsalias dnsdojo dnsup does-it dontexist dsmynas dynalias dynathome dynu dynuddns dynv6
net: eastasia.azurestaticapps eastus2.azurestaticapps eating-organic edgekey edgekey-staging edgesuite
net: edgesuite-staging endofinternet familyds fastlylb feste-ip file.core.usgovcloudapi file.core.windows
net: firewall-gateway fra1-de.cloudjiffy from-az from-co from-la from-ny gb gets-it ggff grafana-dev ham-radio-op
net: heteml hicam homeftp homeip homelinux homeunix hu in in-dsl in-the-band in-vpn iobb ipifony ipv64 is-a-chef
net: is-a-geek isa-geek j.scaleforce jelastic.saveincloud jls-sto1.elastx jls-sto2.elastx jls-sto3.elastx jp
net: keyword-on kicks-ass kinghost knx-server krellian live-on localcert luyani mafelo map.fastlylb meinforum memset
net: moonscale myamaze mydatto mydissent myeffect myfritz mymediapc mypsx myradweb mysecuritycamera myspreadshop
net: mysynology nhlfan njs.jelastic.vps-host no-ip nordeste-idc.saveincloud now-dns office-on-the oninferno opik ownip
net: pages.torproject pgafan podzone privatizehealthinsurance r.cdn77 rackmaze redirectme reserve-online
net: ric.jelastic.vps-host routingthecloud ru sandbox.deno schokokeks scrapper-site se seidat selfip sells-it
net: senseering servebbs serveblog serveftp serveminecraft server-on servicebus.usgovcloudapi servicebus.windows
net: shopselect siteleaf sn.mynetname soc.srcf spryt square7 squares static-access storage.yandexcloud subsc-pay
net: supabase sytes thruhere torproject trafficmanager ts tunnelmole twmail u.channelsdvr uk uni5 user.srcf
net: usgovcloudapp usgovtrafficmanager vpndns vps-host vps.hrsn vusercontent web.core.usgovcloudapi web.core.windows
net: webhop website.yandexcloud west1-us.cloudjiffy westeurope.azurestaticapps westus2.azurestaticapps yandexcloud za
net: zabc
org: accesscam ae al.eu altervista app.os.fedoraproject app.os.stg.fedoraproject asso.eu at.eu au.eu barsy be.eu
org: beta.wmcloud bg.eu blogdns blogsite bmoattachments boldlygoingnowhere c.cdn77 ca.eu cable-modem camdvr cd.eu
org: ch.eu cloud.fedoraproject cloudns cn.eu collegefan couchpotatofries cy.eu cz.eu ddnss de.eu dk.eu dnsalias
org: dnsdojo doesntexist dontexist doomdns dpdns dsmynas duckdns dvrdns dynalias dyndns dynserv edu.eu ee.eu
org: endofinternet endoftheinternet es.eu eu familyds fedorainfracloud fedorapeople fi.eu fr.eu freeddns freedesktop
org: from-me fspages game-host go.dyndns gotdns gr.eu hatenadiary hepforge hk hobby-site home.dyndns homedns homeftp
org: homelinux homeunix hopto hr.eu httpbin hu.eu ie.eu il.eu in-dsl in-vpn in.eu int.eu ip-dynamic is-a-bruinsfan
org: is-a-candidate is-a-celticsfan is-a-chef is-a-geek is-a-knight is-a-linux-user is-a-patsfan is-a-soxfan is-found
org: is-local is-lost is-saved is-very-bad is-very-evil is-very-good is-very-nice is-very-sweet is.eu isa-geek it.eu
org: jp.eu jpn js kicks-ass kr.eu lt.eu lu.eu lv.eu me.eu misconfused mk.eu mlbfan mt.eu my-firewall my.eu myfirewall
org: myftp mysecuritycamera mywire net.eu nflfan ng.eu nl.eu no-ip no.eu now-dns nz.eu pimienta pl.eu podzone poivron
org: potager pt.eu pubtls read-books readmyblog ro.eu routingthecloud roxa rsc.cdn77 ru.eu s3.teckids se.eu selfip
org: sellsyourhome servebbs serveftp servegame si.eu sk.eu small-web spdns ssl.origin.cdn77-secure stuff-4-sale
org: sweetpepper toolforge tr.eu tunk tuxfamily twmail ufcfan uk.eu us us.eu webhop webredirect wmcloud wmflabs za
org: zapto
edu: git-pages.rit
gov:
mil:
int: eu
info: barrel-of-knowledge barrell-of-knowledge barsy cloudns dnsupdate dvrcam dynamic-dns dyndns for-our forumz
info: groks-the groks-this here-for-more ilovecollege knowsitall mayfirst mittwald mittwaldserver no-ip nsupdate
info: selfip typo3server v-info webhop
biz: activetrail cloud-ip cloudns dscloud dyndns for-better for-more for-some for-the jozi mmafan myftp no-ip orx
biz: selfip webhop
name: forgot.her forgot.his ispmanager keenetic
pro: aaa aca acct avocat bar barsy cloudns cpa eng jur keenetic law med ngrok recht
io: *.azurecontainer *.moonscale *.on-k3s *.on-rio *.raw.icp0 *.raw.icp1 *.s.brave *.stolos *.sys.qcx 2038 ap.ngrok
io: apigee apps.lair au.ngrok b-data barsy basicserver beagleboard bitbucket bluebite boxfuse brave browsersafetymark
io: bubbleapps cdn.bubble cleverapps client.scrypted cloudbeesusercontent co com darklang dedyn definima
io: devices.resinstaging drive-platform dyndns.dappnode editorx edu edugit eu.ngrok fh-muenster gitbook github gitlab
io: gov hasura-app hostyhosting hypernode icp0 icp1 id.forgerock in.ngrok jele jp.ngrok keenetic kiloapps loginline
io: lolipop mil mo-siemens mock.pstmn musician myaddr myrdbx net ngrok nom org paas.beebyte pantheonsite pstmn qcx
io: qoto qzz readthedocs resindevice sa.ngrok sandcats sekd1.beebyteapp site.rb-hosting stage.nodeart telebit tickets
io: us.ngrok utwente vaporcloud virtualserver webflow webflowtest webthings wixstudio
ai: com framer kiloapps net off org uwu
app: *.beget *.developer *.hosted *.mtls.run *.northflank *.privatelink.snowflake *.run *.s.brave *.snowflake *.upsun
app: *.zerops aiven base44 botdash brave claude clerk clerkstage cloudflare codepen convex corespeed csb e2b easypanel
app: edgecompute encr expo flutterflow framer frontend.encr gadget github hackclub hasura id.replit leapcell loginline
app: lovable luyani magicpatterns medusajs messerli miren mocha netlify ngrok ngrok-free noop nyat on-fleek on.expo
app: on.staging.expo ondigitalocean onhercules pplx preview.csb puter relay.evervault replit shiptoday spawnbase
app: sprites staging.expo streamlit telebit typedream up.railway vercel wal wasmer web windsurf wnext zeabur
dev: *.gateway *.inbrowser *.lcl *.lclstage *.s.brave *.stg *.stgstage *.user.localcert *.webhare api.lp archer.replit
dev: barsy bearblog bones.replit botdash brave canary.replit codepen deno deno-staging erp fly githubpreview
dev: global.replit grebedoc hacker.replit hrsn id.replit is-a is-a-fullstack is-a-good is-cool is-not-a iserv
dev: janeway.replit kim.replit kira.replit kirk.replit leapcell localplayer loginline lp mediatech mocha-sandbox modx
dev: myaddr ngrok ngrok-free objects.lp odo.replit pages panel paris.replit payload picard.replit pike.replit
dev: platter-app prerelease.replit r2 reed.replit relay.evervault replit riker.replit runcontainers sisko.replit
dev: spock.replit staging.replit sulu.replit t3.storage t3.storageapi tarpit.replit teams.replit tucker.replit vercel
dev: vivenushop web.erp wesley.replit worf.replit workers xmit
co: *.clusters.rdpa *.otap *.srvrless.rdpa *.xmit carrd com crd edu firewalledreplit gov hidns id.firewalledreplit
co: id.repl leadpages lpages mil mypi net nom org realtime.supabase repl storage.supabase supabase umso
me: ac barsy brasilia c66 co craft ddns diskstation dnsfor dscloud edgestack edu filegear filegear-sg gov grok hopto
me: i234 its loginto lohmus mcdir mybox myds net nohost noip org priv seprox.hooc site.transip soundcast synology tcp4
me: vp4 webhop
tv: better-than dyndns from on-the-web sakura worse-than
cc: ccwu cleverapps cloud-ip cloudns csx ec eu fantasyleague ftpaccess game-server gu instances.spawn myphotos
cc: scrapping sryze twmail uk us
xyz: *.telebit botdash caffeine exe opentunnel
so: com edu gov me net org surveys
sh: botda com ent.platform eu.platform gov hashbang lovable mil net now org teleport us.platform
gg: *.at.ply botdash co d6.ply daemon.panel kaas net org panel stackit
to: 611 com direct.quickconnect edu gov mil net nett org oya vpnplus x0
ly: com edu gov id med net org plc sch
fm: *.user com edu net org radio
site: *.cloudera *.platformsh *.tst ams.scw barsy byen caffeine chatgpt co convex cpanel cyon eu-west-1.convex fastvps
site: figma figma-gov heyflow jele jouwweb loginline madethis my.canva notion novecore omniwe opensocial piebox
site: playcode preview puter scw sol sourcecraft square srht support us-east-1.convex waw.scw wpsquared
online: barsy book eero eero-stage heimdns leapcell websitebuilder
cloud: *.begetcdn *.magentosite *.on-rancher *.statics antagonist ca.reclaim ch.trendhosting convex cs.keliweb
cloud: de.trendhosting diadem dnshome elementor emergent es-1.axarnet eu-west-1.convex eu.encoway hstgr
cloud: it1.eur.aruba.jenv-aruba it1.jenv-aruba jele jote jotelulu keliweb kuleuven laravel linkyard matlab
cloud: observablehq online-server oxa perspecta primetel ravendb runs.onstackit servebolt tn.oxa trafficplex uk.oxa
cloud: uk.primetel uk.reclaim unison-services urown us-east-1.convex us.reclaim vapor vip.jelastic voorloper zap
page: aem codeberg deuxfleurs heyflow hlx mybox pdns plesk prvcy rocky statichost
link: *.dweb *.inbrowser canva cyon ipfs.nftstorage ipfs.storacha ipfs.w3s joinmc keenetic myfritz mypep
live: *.ewp aem hlx
tech: cleverapps
store: barsy sellfy shopware storebase
shop: barsy barsyonline base hoplix shopware
blog:
top: *.wadl ntdll
eu: *.nxa *.transurl auth.cognito-idp.eusc-de-east-1.on.amazonwebservices barsy cloudns deuxfleurs directwp dnshome
eu: jelastic.dogado prvw spdns
sg: com edu enscaled gov net org
uk: *.oraclegovcloudapps *.sch ac adimo.co affinitylottery.org api.gov barsy barsy.co barsyonline.co campaign.gov co
uk: conn copro cust.retrosnub.co glug.org gov hosp independent-commission independent-inquest independent-inquiry
uk: independent-panel independent-review j.layershift.co ltd lug.org lugs.org me myspreadshop.co net nh-serv.co nhs
uk: nimsite no-ip.co org plc police public-inquiry pymnt raffleentry.org royal-commission service.gov
uk: weeklylottery.org
cn: *.airflow.cn-north-1.on.amazonwebservices.com *.airflow.cn-northwest-1.on.amazonwebservices.com
cn: *.cn-north-1.airflow.amazonaws.com *.cn-northwest-1.airflow.amazonaws.com *.compute.amazonaws.com
cn: *.elb.amazonaws.com *.rds.cn-north-1.amazonaws.com *.rds.cn-northwest-1.amazonaws.com ac ah as.sh bj canva-apps
cn: cn-north-1.eb.amazonaws.com cn-northwest-1.eb.amazonaws.com com cq direct.quickconnect edu
cn: emrappui-prod.cn-north-1.amazonaws.com emrappui-prod.cn-northwest-1.amazonaws.com
cn: emrnotebooks-prod.cn-north-1.amazonaws.com emrnotebooks-prod.cn-northwest-1.amazonaws.com
cn: emrstudio-prod.cn-north-1.amazonaws.com emrstudio-prod.cn-northwest-1.amazonaws.com
cn: execute-api.cn-north-1.amazonaws.com execute-api.cn-northwest-1.amazonaws.com fj gd gov gs gx gz ha hb he hi hk hl
cn: hn jl js jx khsj ln mil mo my.canvasite myqnapcloud net nm notebook.cn-north-1.sagemaker.com
cn: notebook.cn-northwest-1.sagemaker.com nx org qh s3-accesspoint.cn-north-1.amazonaws.com
cn: s3-accesspoint.cn-northwest-1.amazonaws.com s3-accesspoint.dualstack.cn-north-1.amazonaws.com
cn: s3-accesspoint.dualstack.cn-northwest-1.amazonaws.com s3-deprecated.cn-north-1.amazonaws.com
cn: s3-object-lambda.cn-north-1.amazonaws.com s3-object-lambda.cn-northwest-1.amazonaws.com
cn: s3-website.cn-north-1.amazonaws.com s3-website.cn-northwest-1.amazonaws.com
cn: s3-website.dualstack.cn-north-1.amazonaws.com s3.cn-north-1.amazonaws.com s3.cn-northwest-1.amazonaws.com
cn: s3.dualstack.cn-north-1.amazonaws.com s3.dualstack.cn-northwest-1.amazonaws.com sc sd sh sn
cn: studio.cn-north-1.sagemaker.com studio.cn-northwest-1.sagemaker.com sx tj
cn: transfer-webapp.cn-north-1.on.amazonwebservices.com transfer-webapp.cn-northwest-1.on.amazonwebservices.com tw xj
cn: xn--55qx5d xn--io0a7i xn--od0alg xz yn zj
hk: com edu gov idv inc ltd net org xn--55qx5d xn--ciqpn xn--gmq050i xn--gmqw5a xn--io0a7i xn--lcvr32d xn--mk0axi
hk: xn--mxtq1m xn--od0alg xn--od0aq3b xn--tn0ag xn--uc0atv xn--uc0ay4a xn--wcvs22d xn--zf0avx
tw: club com ebiz edu game gov idv mil mydns mymailer.com net org url
my: biz com edu gov mil name net org
au: act act.edu asn catholic.edu com conf edu gov id mel.cloudlets.com myspreadshop.com net nsw nsw.edu nt nt.edu org
au: oz qld qld.edu qld.gov sa sa.edu sa.gov tas tas.edu tas.gov vic vic.edu vic.gov wa wa.edu wa.gov
nz: ac cloudns co cri geek gen govt health iwi kiwi maori mil net org parliament school xn--mori-qsa
de: *.bwcloud-os-instance *.frusky *.xenonconnect 123webseite 12hp 2ix 4lima barsy bplaced co com community-pro
de: customer.speedpartner ddnss ddnssec diskussionsbereich dnshome dnsupdater dyn-berlin dyn-ip24 dyn.cosidns
de: dyn.ddnss dyn.home-webserver dynamisches-dns dyndns.ddnss dyndns1 dyndnssec firewall-gateway fuettertdasnetz
de: git-repos goip heimdns home-webserver home64 in-berlin in-brb in-butter in-dsl in-vpn internet-dns
de: io.noc.ruhr-uni-bochum ipv64 iservschule isteingeek istmein keymachine l-o-g-i-n lcube-server lebtimnetz
de: leitungsen lima-city logoip mein-iserv my my-gateway my-router myhome-server myspreadshop
de: pages-research.it.hs-heilbronn pages.it.hs-heilbronn rub ruhr-uni-bochum schuldock schulplattform schulserver
de: spdns square7 srvdns svn-repos taifun-dns test-iserv traeumtgerade virtual-user virtualuser webspaceconfig
de: xn--gnstigbestellen-zvb xn--gnstigliefern-wob
fr: 123siteweb aeroport asso avocat avoues cci chambagri chirurgiens-dentistes chirurgiens-dentistes-en-france com
fr: dedibox experts-comptables fbx-os fbxos freebox-os freeboxos goupile gouv greta huissier-justice kdns medecin
fr: myspreadshop nom notaires on-web pharmacien port prd tm veterinaire ynh
nl: *.transurl 123website cistron co demon gov hosting-cluster khplay myspreadshop
ch: *.firenet *.svc.firenet 123website 12hp 2ix 4lima alp1.ae.flow appengine.flow cloudns cust.cloudscale dnsking
ch: gotdns lima-city linkyard-cloud lpg.objectstorage myspreadshop objects.lpg.cloudscale objects.rma.cloudscale
ch: rma.objectstorage square7
ie: gov myspreadshop
co.jp:
ne.jp: gehirn ivory mail-box mints mokuren opal sakura sumomo topaz user.aseinet
or.jp:
ac.jp:
go.jp:
co.kr:
or.kr:
co.in:
com.br: simplesite
co.za:
`;
const parsed = (() => {
  const roots = new Set(), rules = new Set(), wild = new Set();
  for (const line of PSL_SNAPSHOT.split('\n')) {
    const m = /^([a-z0-9.-]+):(.*)$/.exec(line);
    if (!m) continue;
    roots.add(m[1]);
    for (const r of m[2].split(' ').filter(Boolean)) (r.startsWith('*.') ? wild : rules).add(`${r.replace(/^\*\./, '')}.${m[1]}`);
  }
  return { roots, rules, wild };
})();
/** Registrable names with many tenant suffixes beneath them: every host there keys by its full hostname. */
export const ZONES = Object.freeze(["amazonaws.com", "amazoncognito.com", "crm.dev", "evennode.com", "fastly.net", "k2.cloud", "massivegrid.net", "mythic-beasts.com", "scw.cloud", "thingdust.io"]);
export const ROOTS = Object.freeze([...parsed.roots]);

const HOST = /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/;
const under = (host, name) => host === name || host.endsWith(`.${name}`);

/** The key of a hostname (lowercase, as URL gives it): see the header. null: not a host name we key. An IPv4 address
 * (URL writes it dotted-decimal) ends in no root, so it keys as itself like any other host under no root. */
export function hostKey(hostname) {
  if (typeof hostname !== 'string') return null;
  const host = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  if (/^\[[0-9a-f:.]+\]$/.test(host)) return host;
  if (!HOST.test(host)) return null;
  const labels = host.split('.');
  const root = labels.map((_, i) => labels.slice(i).join('.')).find(s => parsed.roots.has(s));
  if (!root || ZONES.some(z => under(host, z))) return host;
  // The PSL's own algorithm within the root: the longest matching rule (the root itself is one), plus one label.
  const i = labels.findIndex((_, j) => {
    const s = labels.slice(j).join('.');
    return s === root || parsed.rules.has(s) || (j + 1 < labels.length && parsed.wild.has(labels.slice(j + 1).join('.')));
  });
  return i <= 0 ? host : labels.slice(i - 1).join('.');
}

/** {key, origin} of an http(s) URL, or null (not one, or no host we key). */
export function siteOf(url) {
  if (typeof url !== 'string' || url.length > URL_MAX) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  const key = hostKey(u.hostname);
  return key ? { key, origin: u.origin } : null;
}

/* ------------------------------------------------------------------ evidence */

/** The evidence file next to the settings file (so a test's private settings path keeps it private too). */
export const evidencePath = settingsFile => path.join(path.dirname(settingsFile), 'site-evidence.json');
const KEY = /^(?=.{1,255}$)(?:\[[0-9a-f:.]+\]|[a-z0-9_.-]+)$/;
const COUNT_MAX = 1_000_000;

/** The valid part of a parsed file: finite records only (anything else is dropped, never repaired into meaning). */
export function cleanEvidence(data, now) {
  const out = dict();
  const sites = !Array.isArray(data) && own(data, 'version') === 1 ? own(data, 'sites') : null;
  if (!sites || typeof sites !== 'object' || Array.isArray(sites)) return out;
  for (const [key, kinds] of Object.entries(sites)) {
    if (!KEY.test(key) || !kinds || typeof kinds !== 'object' || Array.isArray(kinds)) continue;
    const rec = dict();
    for (const kind of KINDS) {
      const r = own(kinds, kind), at = own(r, 'at'), count = own(r, 'count');
      if (!Number.isSafeInteger(at) || !Number.isSafeInteger(count)) continue;
      if (count < 1 || count > COUNT_MAX || at > now + DAY || at < now - EVIDENCE_KEEP_DAYS * DAY) continue;
      rec[kind] = { at, count };
    }
    if (Object.keys(rec).length) out[key] = rec;
  }
  return out;
}

/** One writer at a time across MyChrome servers: a symlink naming `pid:uuid`, reclaimed only when that pid is gone. */
export function withLock(file, fn, { waitMs = 500 } = {}) {
  const lock = `${file}.lock`, token = `${process.pid}:${randomUUID()}`;
  const owner = () => { try { return readlinkSync(lock); } catch { return null; } };
  const dead = value => {
    const pid = Number(/^(\d+):/.exec(value ?? '')?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
  };
  const until = Date.now() + waitMs;
  for (;;) {
    try { symlinkSync(token, lock); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const held = owner();
    if (dead(held)) { try { if (owner() === held) unlinkSync(lock); } catch {} }
    if (Date.now() >= until) return false;
    if (dead(held)) continue;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  try { fn(); return true; } finally { if (owner() === token) unlinkSync(lock); }
}

/** The file's text: a regular file of this user, never through a symlink; '' when missing or not ours. */
export function readOwn(file) {
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | FS.O_NOFOLLOW); } catch { return ''; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.size > 4 * 1024 * 1024) return '';
    return readFileSync(fd, 'utf8');
  } catch { return ''; } finally { closeSync(fd); }
}

export function createEvidenceStore({ file, now = Date.now } = {}) {
  const fileOf = () => (typeof file === 'function' ? file() : file);
  const load = t => { try { return cleanEvidence(JSON.parse(readOwn(fileOf()) || 'null'), t); } catch { return dict(); } };
  return {
    /** The records of one key (an empty dictionary when none). */
    get(key) { const sites = load(now()); return Object.hasOwn(sites, key) ? sites[key] : dict(); },
    /** Count one sighting of `kind` at `key`; false when it could not be written (busy lock, unwritable folder). */
    record(key, kind) {
      if (!KEY.test(String(key)) || !KINDS.includes(kind)) return false;
      const f = fileOf();
      try {
        mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
        return withLock(f, () => {
          const t = now(), sites = load(t), rec = Object.hasOwn(sites, key) ? sites[key] : dict();
          rec[kind] = { at: t, count: Math.min(COUNT_MAX, (Object.hasOwn(rec, kind) ? rec[kind].count : 0) + 1) };
          sites[key] = rec;
          const last = k => Math.max(...Object.values(sites[k]).map(r => r.at));
          const keys = Object.keys(sites).sort((a, b) => last(b) - last(a) || (a < b ? -1 : 1)).slice(0, EVIDENCE_MAX_KEYS);
          const kept = dict();
          for (const k of keys) kept[k] = sites[k];
          const text = JSON.stringify({ version: 1, sites: kept });
          const tmp = `${f}.${process.pid}.${randomUUID()}.tmp`;
          const fd = openSync(tmp, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW, 0o600);
          try { writeSync(fd, text); } finally { closeSync(fd); }
          try { renameSync(tmp, f); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
        });
      } catch { return false; }
    }
  };
}

/* ------------------------------------------------------------------ the decision */

/** Within the decision window (30 days), not in the future. */
const fresh = (r, t) => !!r && r.at <= t + DAY && t - r.at <= DECIDE_DAYS * DAY;
const after = use => LADDER.slice(LADDER.indexOf(use) + 1);

/**
 * The answer for one key (pure). `rule`: the user's rule {use, profile?} or null; `scripts`: saved script names for the
 * origin (null: no store); `evidence`: the key's records.
 */
export function decide({ key, need = null, rule = null, scripts = null, evidence = null, now }) {
  const out = (use, reason, extra = {}) => ({ use, reason, site: key, ...extra, fallback: after(use) });
  const since = r => ({ since: new Date(r.at).toISOString() });
  const blocked = own(evidence, 'blocked'), login = own(evidence, 'login_required'), headless = own(evidence, 'worked_headless');
  if (need === 'user_page') return out('mychrome', 'user_page');
  if (rule) return out(own(rule, 'use'), 'user_rule', own(rule, 'profile') ? { profileHint: own(rule, 'profile') } : {});
  if (BOT_HOSTILE.includes(key)) return out('mychrome', 'bot_hostile');
  if (scripts?.length) return out('mychrome', 'saved_script', { script: scripts });
  if (fresh(blocked, now)) return out('mychrome', 'blocked_seen', since(blocked));
  if (need === 'login') return out('mychrome', 'login_needed');
  if (fresh(login, now)) return out('mychrome', 'login_seen', since(login));
  if (fresh(headless, now)) return out('headless', 'headless_worked', since(headless));
  return out('headless', 'default_headless');
}

/* ------------------------------------------------------------------ TIER1: how MyChrome opens a page itself */

/**
 * TIER1 (owner 2026-11-29: 「agent 应该打开网页都是通过mychrome来操作，然后mychrome根据白名单来执行打开网页，根据情况是无头，还是
 * 打开加载，还是全接管」): the agent always opens pages with open_tab; the server decides the tier from the list.
 *   takeover  a real Chrome tab driven with the real mouse and keyboard (today's behaviour);
 *   loaded    a real Chrome tab with the user's session (actions by page script once the script lane exists);
 *   headless  no real Chrome tab needed (a headless backend, once one exists).
 * The reasons are a closed set (TIER_REASONS); route_failed is the caller's (a router failure: takeover, the most conservative).
 */
export const TIERS = Object.freeze(['takeover', 'loaded', 'headless']);
export const TIER_REASONS = Object.freeze(['user_page', 'bot_hostile', 'user_rule', 'blocked_seen', 'login_needed', 'login_seen',
  'saved_script', 'local', 'headless_worked', 'default_headless', 'route_failed']);
/** open_tab's `why` (optional since TIER1: a hint only), the closed set of the tool schema and the activity row's openWhy. */
export const OPEN_WHY = Object.freeze(['site_restricts_automation', 'needs_user_login', 'same_page_with_user', 'user_asked',
  'other_tool_failed']);
/** TIER1: the tier MyChrome actually served an open with. This batch has no headless backend and no script lane: every tier
 * is still served by the real-Chrome path with its brief takeover. The batches that add them change what they serve. */
export const TIER_SERVED_NOW = 'takeover';
/** open_tab's `why` values that say the page is the user's own (their open page, or they asked for their Chrome). */
export const USER_PAGE_HINTS = Object.freeze(['same_page_with_user', 'user_asked']);
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/**
 * TIER1 rule: a local test page (localhost and *.localhost, loopback, private and link-local addresses: RFC 1918, 127/8,
 * 169.254/16, 0.0.0.0, [::1], fc00::/7, fe80::/10) is never headless. A key as hostKey() gives it (IPs and localhost key as
 * themselves). `.local` (mDNS) names are not included: any name can end in it.
 */
export function isLocalKey(key) {
  if (typeof key !== 'string') return false;
  if (key === 'localhost' || key.endsWith('.localhost')) return true;
  const v4 = IPV4.exec(key);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) ||
      key === '0.0.0.0';
  }
  return key === '[::1]' || /^\[f[cd][0-9a-f]{0,2}:/.test(key) || /^\[fe[89ab][0-9a-f]?:/.test(key);
}
/**
 * TIER1: the tier of one key (pure; first match wins). `rule`: the user's rule {use} or null; `scripts`: saved script
 * names (null: none); `evidence`: the key's records; `hint`: open_tab's `why` (or null).
 *   1 hint same_page_with_user | user_asked  → loaded (takeover when the key is also on the list: 2 or 3)
 *   2 BOT_HOSTILE, or the user's rule use mychrome → takeover
 *   3 blocked seen within 30 days → takeover
 *   4 hint needs_user_login, login_required within 30 days, or a saved site script → loaded
 *   5 a local host (isLocalKey) → loaded
 *   6 otherwise → headless (the user's rule use headless|fetch: user_rule; worked_headless within 30 days: headless_worked)
 * A user rule only raises a site: a key on BOT_HOSTILE, with a fresh block, a login or a script never comes out lower.
 */
export function openTier({ key, rule = null, scripts = null, evidence = null, hint = null, now }) {
  const ruleUse = own(rule, 'use');
  const blocked = own(evidence, 'blocked'), login = own(evidence, 'login_required'), headless = own(evidence, 'worked_headless');
  const listed = BOT_HOSTILE.includes(key) ? 'bot_hostile' : ruleUse === 'mychrome' ? 'user_rule'
    : fresh(blocked, now) ? 'blocked_seen' : null;
  const out = (tier, reason) => ({ tier, reason });
  if (USER_PAGE_HINTS.includes(hint)) return listed ? out('takeover', listed) : out('loaded', 'user_page');
  if (listed) return out('takeover', listed);
  if (hint === 'needs_user_login') return out('loaded', 'login_needed');
  if (fresh(login, now)) return out('loaded', 'login_seen');
  if (Array.isArray(scripts) && scripts.length) return out('loaded', 'saved_script');
  if (isLocalKey(key)) return out('loaded', 'local');
  if (ruleUse === 'headless' || ruleUse === 'fetch') return out('headless', 'user_rule');
  if (fresh(headless, now)) return out('headless', 'headless_worked');
  return out('headless', 'default_headless');
}
/** TIER1: the key of any http(s) URL (no length limit: only the host is used), or null. */
export function keyOfUrl(url) {
  if (typeof url !== 'string') return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  return ['http:', 'https:'].includes(u.protocol) ? hostKey(u.hostname) : null;
}
/** TIER1: a router failure (no key, a source that threw or did not answer in time): takeover, the most conservative. */
export const TIER_FAILED = Object.freeze({ tier: 'takeover', reason: 'route_failed' });

/* ------------------------------------------------------------------ saved site scripts (optional) */

/**
 * The STORE8 store (src/site-scripts.js, createSiteScriptStore().list({site: origin})) when this build has it; null
 * when it does not (the source is skipped). Only its public list is used: names of the origin's usable scripts.
 */
export function storeScripts({ load = () => import('./site-scripts.js') } = {}) {
  let store;
  return async origin => {
    if (store === undefined) {
      store = await Promise.resolve().then(load).then(m => typeof m?.createSiteScriptStore === 'function' ? m.createSiteScriptStore() : null,
        () => null).catch(() => null);
    }
    if (!store) return null;
    const list = await store.list({ site: origin });
    return (Array.isArray(list) ? list : []).filter(s => !own(s, 'status') && typeof own(s, 'name') === 'string').map(s => own(s, 'name')).sort().slice(0, 5);
  };
}

/* ------------------------------------------------------------------ the tool */

const reply = result => ({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: { result } });
/** A refusal (bad_url | route_failed): finite words, the submitted URL never echoed. */
export function siteRouteRefusal(code) {
  const text = code === 'bad_url'
    ? '❌ site_route：url 不是可用的 http(s) 网址（bad_url）。这次没有记录，也没有读取页面（not_sent）。给出完整的 http:// 或 https:// 网址后再调用一次。'
    : `❌ site_route 没能给出答案（route_failed）。没有读取页面（not_sent）。按这条规则自己选：${RULE_TEXT}`;
  return { isError: true, content: [{ type: 'text', text }], structuredContent: { error: { code, inputDelivery: 'not_sent' } } };
}

/**
 * TIER1: site_route is no longer served (owner 2026-11-29: 「在prompt层面应该就是 网页用mychome 执行启动，就完了，agent不需要知道
 * 那么多」). A call from an older prompt gets this finite reply: nothing read, recorded or echoed (not_sent).
 */
export const RETIRED_TEXT = '❌ site_route 已停用（retired）：MyChrome 现在自己决定每个网站怎么打开。这次没有读取页面，也没有记录（not_sent）。\n' +
  '下一步：直接用 open_tab 打开网页。';
export function siteRouteRetired() {
  return { isError: true, content: [{ type: 'text', text: RETIRED_TEXT }],
    structuredContent: { error: { code: 'retired', inputDelivery: 'not_sent' } } };
}

/** CATALOG1 (docs/catalog1-design.md §8.3): the reply's pointer to a site's element catalog; never changes `use`. */
export const CATALOG_READ = 'site_flow {action:"catalog", url} before you start';
/** The catalog hint of a summary {surfaces, rev} (src/catalog-store.js summary), or null: finite ids and a revision only. */
export function catalogHint(summary) {
  const surfaces = own(summary, 'surfaces'), rev = own(summary, 'rev');
  if (!Array.isArray(surfaces) || !surfaces.length || surfaces.length > 8 || !surfaces.every(s => typeof s === 'string' && /^[a-z0-9][a-z0-9_]{0,47}$/.test(s))
    || !Number.isSafeInteger(rev) || rev < 0) return null;
  return { surfaces: [...surfaces], rev, read: CATALOG_READ };
}

/**
 * `rules()`: the user's rules ([{domain, use, profile?}], already validated by src/settings.js); `scripts(origin)`: the
 * saved-script source (null: absent); `store`: the evidence store; `catalogs(key)`: CATALOG1's catalog summary for the
 * site key (null: none), read within scriptsMs like the scripts; a failing or slow source is skipped.
 */
export function createSiteRouter({ rules = () => [], scripts = async () => null, store, now = Date.now, scriptsMs = SCRIPTS_MS,
  catalogs = async () => null } = {}) {
  const ruleFor = key => {
    for (const r of rules() ?? []) if (siteOf(`https://${own(r, 'domain')}/`)?.key === key) return r;
    return null;
  };
  /** The saved scripts within scriptsMs; a store that fails or does not answer in time is skipped. */
  const scriptsFor = async origin => {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, scriptsMs, null); });
    try { return await Promise.race([Promise.resolve().then(() => scripts(origin)).catch(() => null), late]); }
    finally { clearTimeout(timer); }
  };
  const catalogFor = async key => {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, scriptsMs, null); });
    try { return catalogHint(await Promise.race([Promise.resolve().then(() => catalogs(key)).catch(() => null), late])); }
    finally { clearTimeout(timer); }
  };
  return {
    async route(args) {
      const site = siteOf(own(args, 'url'));
      if (!site) return siteRouteRefusal('bad_url');
      const report = KINDS.includes(own(args, 'report')) ? own(args, 'report') : null;
      const recorded = report ? store.record(site.key, report) : null;
      const need = NEEDS.includes(own(args, 'need')) ? own(args, 'need') : null;
      const result = decide({ key: site.key, need, rule: ruleFor(site.key), scripts: await scriptsFor(site.origin),
        evidence: store.get(site.key), now: now() });
      const catalog = await catalogFor(site.key);
      return reply({ ...result, ...(report ? { recorded } : {}), ...(catalog ? { catalog } : {}) });
    },
    /**
     * TIER1: {tier, reason, key} for opening `url` with open_tab's `why` as `hint` (openTier). Never throws: no key, a source
     * that throws, or a saved-script store that does not answer within scriptsMs is TIER_FAILED (takeover, route_failed).
     */
    async tier(url, hint = null) {
      const key = keyOfUrl(url);
      if (!key) return { ...TIER_FAILED, key: null };
      try {
        let origin;
        try { origin = new URL(url).origin; } catch { origin = null; }
        let timer;
        const late = new Promise((_, reject) => { timer = setTimeout(reject, scriptsMs, new Error('scripts_timeout')); });
        let names;
        try { names = await Promise.race([Promise.resolve().then(() => scripts(origin)), late]); } finally { clearTimeout(timer); }
        const t = openTier({ key, rule: ruleFor(key), scripts: names, evidence: store.get(key), hint, now: now() });
        return TIERS.includes(t.tier) && TIER_REASONS.includes(t.reason) ? { ...t, key } : { ...TIER_FAILED, key };
      } catch { return { ...TIER_FAILED, key }; }
    },
    /** B3: MyChrome finalised a site_blocked refusal on this URL. */
    blocked(url) {
      const site = siteOf(url);
      return site ? store.record(site.key, 'blocked') : false;
    }
  };
}
