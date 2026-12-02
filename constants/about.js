/**
 * Copy for the About page and the home page intro: the indexable text search
 * engines rank this site on. ABOUT_FAQ also feeds the FAQPage structured data
 * (services/seo.js), so the markup always matches what is on the page.
 * English only for now; other locales show it as is.
 */

export const HOME_INTRO = {
  heading: 'Private Ethereum transactions with Tornado Cash',
  text:
    'Every Ethereum transaction is public: anyone can follow the money from one address to the next. ' +
    'Tornado Cash is a non-custodial privacy tool that breaks that on-chain link. You deposit a fixed amount ' +
    'into a pool shared with many other users, then withdraw it to any address with a zero-knowledge proof. ' +
    'The proof shows that you own one of the deposits without revealing which one.',
  features: [
    {
      title: 'Non-custodial',
      text: "Funds are held by smart contracts, not by an operator. Only the holder of a deposit's secret note can withdraw it."
    },
    {
      title: 'Zero-knowledge privacy',
      text: 'The zk-SNARK proof is generated in your browser, so your note never leaves your device.'
    },
    {
      title: 'Compliance when you need it',
      text: 'The compliance tool lets you prove where your funds came from by linking your own deposit and withdrawal.'
    }
  ],
  linkText: 'Learn how Tornado Cash works'
}

export const ABOUT_INTRO =
  'Tornado Cash is an open-source, non-custodial privacy tool for Ethereum and other EVM networks. ' +
  'It uses zero-knowledge proofs to let you send crypto to a new address without a public link to where it came from.'

export const ABOUT_SECTIONS = [
  {
    id: 'why-privacy',
    title: 'Why on-chain privacy matters',
    paragraphs: [
      'Blockchains are transparent by design. Once someone links an address to your name, they can see your balance, your income and everyone you pay. ' +
        'Businesses reveal their suppliers and payroll, and individuals reveal their savings to anyone who looks.',
      'Tornado Cash restores the kind of financial privacy people expect from a bank account, without handing custody of their funds to anyone.'
    ]
  },
  {
    id: 'how-it-works',
    title: 'How Tornado Cash works',
    steps: [
      {
        title: 'Deposit',
        text: 'Choose a pool, such as 0.1, 1, 10 or 100 ETH, and deposit that amount. Your browser creates a random secret and gives it to you as a note. Only a hash of it, the commitment, is stored on-chain.'
      },
      {
        title: 'Wait',
        text: 'Your deposit joins every other deposit in the same pool. The more deposits made after yours, the larger the anonymity set your withdrawal hides in.'
      },
      {
        title: 'Withdraw',
        text: 'Paste your note and enter any recipient address. Your browser generates a zk-SNARK proof that you own an unspent deposit in the pool without revealing which one. The contract verifies the proof and sends the funds.'
      },
      {
        title: 'Use a relayer (optional)',
        text: 'A relayer submits the withdrawal and pays its gas in exchange for a fee, so the new address does not need ETH from a traceable source.'
      }
    ]
  },
  {
    id: 'anonymity-tips',
    title: 'Tips for better anonymity',
    list: [
      'Withdraw to a fresh address that has never interacted with your deposit address.',
      'Wait before withdrawing: more deposits in the pool after yours means a larger anonymity set.',
      'Use a relayer so the recipient does not need gas from a wallet linked to you.',
      'Avoid obvious patterns, such as withdrawing minutes after depositing or sending everything straight back to an address you already use.'
    ]
  },
  {
    id: 'note',
    title: 'Your note is the key',
    paragraphs: [
      'The note is the only proof that you own a deposit. Anyone who has it can withdraw the funds, and if you lose it, no one can recover them. ' +
        'Save it somewhere safe and never share it, not even with someone claiming to be support.',
      'You can also keep an encrypted backup of your notes on-chain with a note account.'
    ]
  },
  {
    id: 'compliance',
    title: 'Compliance tool',
    paragraphs: [
      'Privacy should not stop you from proving where your money came from. The compliance tool takes your note and produces a report that links your deposit and withdrawal transactions, ' +
        'which you can share with an exchange, an accountant or an auditor.'
    ],
    link: { to: '/compliance', text: 'Open the compliance tool' }
  },
  {
    id: 'networks',
    title: 'Supported networks and pools',
    paragraphs: [
      'Ethereum (ETH, DAI, cDAI, USDC, USDT and WBTC), BNB Smart Chain (BNB), Polygon (MATIC), Gnosis Chain (xDAI), Arbitrum One and Optimism (ETH), and Avalanche (AVAX). ' +
        'Each token has several pools with fixed deposit amounts, which keeps every deposit in a pool identical.'
    ]
  },
  {
    id: 'open-source',
    title: 'Open source and community governed',
    paragraphs: [
      'The smart contracts and this interface are open source. Protocol changes go through on-chain proposals that TORN holders vote on in Tornado Cash governance.'
    ],
    link: { to: '/governance', text: 'View governance proposals' }
  }
]

export const ABOUT_FAQ = [
  {
    question: 'Is Tornado Cash custodial?',
    answer:
      'No. Deposits are held by smart contracts, not by a company or an operator. Only the holder of a note can withdraw its deposit.'
  },
  {
    question: 'What is a Tornado Cash note?',
    answer:
      'A text string starting with "tornado-" that contains the secret for one deposit. It is created in your browser when you deposit and is required to withdraw. Keep it private and backed up.'
  },
  {
    question: 'What happens if I lose my note?',
    answer:
      'The deposit can no longer be withdrawn. No one can recover a lost note, so back it up before you confirm a deposit.'
  },
  {
    question: 'How long should I wait before withdrawing?',
    answer:
      'There is no fixed rule. Privacy comes from the number of deposits made into the same pool between your deposit and your withdrawal, and the app shows how many deposits were made after yours. Waiting for more of them makes your withdrawal harder to link.'
  },
  {
    question: 'What does a relayer do, and what does it cost?',
    answer:
      'A relayer sends the withdrawal transaction for you and pays its gas, so your new address does not need ETH first. It takes a fee from the withdrawn amount, and the app shows the fee before you confirm.'
  },
  {
    question: 'Can I prove where my funds came from?',
    answer:
      'Yes. Paste your note into the compliance tool to get a report that links your deposit and withdrawal transactions.'
  },
  {
    question: 'Which wallets can I use?',
    answer:
      'Any browser wallet that supports the network, such as MetaMask, or a mobile wallet connected through WalletConnect.'
  }
]

export const ABOUT_DISCLAIMER =
  'Tornado Cash is open-source software provided as is. You are responsible for complying with the laws that apply to you.'
