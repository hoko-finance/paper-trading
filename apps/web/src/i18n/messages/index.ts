import { apiKey } from './api-key';
import { auth } from './auth';
import { confirm } from './confirm';
import { editionMessages } from './edition';
import { exchange } from './exchange';
import { marketData } from './market-data';
import { markets } from './markets';
import { misc } from './misc';
import { notify } from './notify';
import { oauth } from './oauth';
import { option } from './option';
import { order } from './order';
import { paper } from './paper';
import { perp } from './perp';
import { positions } from './positions';
import { priceAlert } from './price-alert';
import { shell } from './shell';
import { signupOffer } from './signup-offer';
import { tpsl } from './tpsl';
import { tradeNote } from './trade-note';
import { tradePlaybook } from './trade-playbook';

export const messages = {
  ...shell,
  ...auth,
  ...exchange,
  ...order,
  ...perp,
  ...option,
  ...tpsl,
  ...positions,
  ...notify,
  ...misc,
  ...confirm,
  ...signupOffer,
  ...paper,
  ...tradeNote,
  ...tradePlaybook,
  ...priceAlert,
  ...marketData,
  ...markets,
  ...apiKey,
  ...oauth,
  ...editionMessages,
} as const;
