import type {WalletChoice} from './types';
// Rabby can announce one provider and expose a separate compatibility wrapper.
// These flags identify a duplicate picker entry, never wallet capabilities or trust.
const rabby=(wallet:WalletChoice)=>wallet.source==='injected'
 ? (wallet.provider as {isRabby?:boolean}).isRabby===true
 : wallet.rdns==='io.rabby'||!wallet.rdns&&(wallet.provider as {isRabby?:boolean}).isRabby===true;
export function mergeWalletChoice(wallets:WalletChoice[],choice:WalletChoice):WalletChoice[]{
 const existing=wallets.find(w=>w.id===choice.id||w.provider===choice.provider);
 if(existing){
  // Prefer an announcement for the same provider, preserving all other wallets.
  if(existing.provider===choice.provider&&existing.source==='injected'&&choice.source==='announced'){
   return wallets.map(w=>w===existing?choice:w).filter(w=>w===choice||!(rabby(choice)&&w.source==='injected'&&rabby(w)));
  }
  return wallets;
 }
 if(choice.source==='injected'&&rabby(choice)&&wallets.some(w=>w.source==='announced'&&rabby(w)))return wallets;
 const keep=choice.source==='announced'&&rabby(choice)?wallets.filter(w=>!(w.source==='injected'&&rabby(w))):wallets;
 return [...keep,choice];
}
