// A car dealer registers, is approved, lists a known car, adds a car still shipping (chassis number later),
// enters its bond deadline, import costs and broker terms, changes a price, sends a buyer a report link,
// records a sale (price kept private) and adds a salesperson.
import { expect, test } from '@playwright/test';
import writeXlsxFile from 'write-excel-file/node';
import { a11y, createAdmin, shot, signIn, testPhoto } from './helpers';

const stamp = String(Date.now()).slice(-7);
const OWNER = `+2567090${stamp}`;
const ADMIN = `+2567100${stamp}`;
const NAME = `Kisementi Car Bond ${stamp}`;

test.beforeAll(() => createAdmin(ADMIN, 'Ruth (SAZO reviewer)'));

test('list cars, share a buyer link, record a sale', async ({ browser }) => {
  const dealer = await (await browser.newContext()).newPage();
  await signIn(dealer, OWNER, { name: 'Moses Dealer', next: '/business/register' });
  await dealer.getByLabel(/Car dealer/).check();
  await dealer.getByLabel('Registered business name *').fill(`${NAME} Ltd`);
  await dealer.getByLabel('Name customers know you by').fill(NAME);
  await dealer.getByRole('button', { name: 'Register business' }).click();
  // A new dealer goes straight into the dealer console and prepares stock while SAZO checks the business.
  await expect(dealer.getByRole('heading', { name: `${NAME}: cars for sale` })).toBeVisible();
  await expect(dealer.getByRole('heading', { name: 'Registered. SAZO is checking your business' })).toBeVisible();
  const listUrl = dealer.url().replace(/\?.*$/, '');
  const menu = dealer.getByRole('navigation', { name: 'Dealer' });
  await expect(menu.getByRole('link', { name: /Cars for sale/ })).toBeAttached();
  for (const later of ['Enquiries', 'Sold', 'Commission', 'Add many cars', 'Team']) await expect(menu.getByRole('link', { name: later, exact: true })).toHaveCount(0);
  await a11y(dealer);
  // The list only; "Add a car" opens the form in the same space.
  await dealer.getByRole('link', { name: 'Add a car' }).first().click();
  await dealer.getByLabel('Make', { exact: true }).fill('Toyota');
  await dealer.getByLabel('Model', { exact: true }).fill('Wish');
  await dealer.getByLabel('Number plate').fill('UBR 314W');
  await dealer.getByLabel('Asking price (UGX) *').fill('41,000,000');
  await dealer.getByRole('radio', { name: /^New/ }).check();
  await dealer.getByRole('button', { name: 'Add the car' }).click();
  await expect(dealer.getByRole('region', { name: 'Joins SAZO once your business is approved' })).toContainText('Plate UBR 314W');
  await expect(dealer.getByText('Joins SAZO after approval')).toBeVisible();
  await dealer.goto(listUrl);
  await expect(dealer.getByRole('listitem').filter({ hasText: 'UBR 314W' })).toContainText('Joins SAZO after approval');
  await dealer.getByRole('link', { name: 'Finish the approval steps' }).click();
  // The National ID is optional (D-141): this dealer is approved without sending one.
  await expect(dealer.getByRole('heading', { name: 'Your National ID (optional)' })).toBeVisible();
  const businessUrl = dealer.url();
  /** The "Add a car" panel stays open after a mistake; open it only if it is closed. */
  const openAdd = async () => { if (!(await dealer.getByLabel('Make', { exact: true }).isVisible())) await dealer.getByRole('link', { name: 'Add a car' }).first().click(); };

  const admin = await (await browser.newContext()).newPage();
  await signIn(admin, ADMIN, { next: '/admin/organisations' });
  await admin.getByRole('listitem').filter({ hasText: NAME }).getByRole('link').click();
  const card = admin.getByRole('region', { name: 'Details' });
  await card.getByLabel(/Reason/).fill('Yard visited; trading licence valid');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(admin.getByRole('status')).toContainText('approve');

  await dealer.goto(businessUrl);
  // Notifications from Business details open beside the side bar, not in place of the whole page (5 Nov 2026).
  await menu.getByRole('link', { name: /^Notifications/ }).click();
  await expect(dealer).toHaveURL(/\/business\/.*panel=notifications/);
  await expect(dealer.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
  await expect(menu).toBeVisible();
  await dealer.goto(businessUrl);
  // The logo (D-186): picked, it is saved at once and shows in the side bar; each change is listed with who made it.
  const logoCard = dealer.getByRole('region', { name: 'Logo' });
  await logoCard.locator('input[type=file]').setInputFiles('public/images/sazo-logo.webp');
  await expect(dealer.getByRole('status')).toContainText('Logo saved');
  await expect(logoCard).toContainText('Logo added by');
  // On a phone the logo shows in the strip at the top, and large on the card.
  await expect(dealer.locator('[data-phone-strip] img[src^="/pictures/"]')).toBeVisible();
  await expect.poll(() => logoCard.locator('img[src^="/pictures/"]').first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await a11y(dealer);
  await shot(dealer, 'dealer-logo');
  await dealer.getByRole('link', { name: 'Open your cars for sale' }).click();
  await expect(dealer.getByRole('heading', { name: `${NAME}: cars for sale` })).toBeVisible();
  // Approved: the car added while waiting has joined SAZO by itself, and the rest of the console is open.
  await expect(dealer.getByRole('heading', { name: /SAZO is checking your business/ })).toHaveCount(0);
  const wish = dealer.getByRole('listitem').filter({ hasText: 'UBR 314W' });
  await expect(wish).not.toContainText('Joins SAZO after approval');
  await expect(wish).toContainText(/Nothing flagged|to check|serious/);
  await expect(menu.getByRole('link', { name: 'Enquiries', exact: true })).toBeAttached();
  // The garage app's layout: a compact top bar (no site links, the online badge), no site footer,
  // and Appearance as one dropdown in Settings inside the page.
  const top = dealer.getByRole('banner');
  await expect(top.getByText('Online', { exact: true })).toBeVisible();
  await expect(top.getByRole('link', { name: 'Compare Cars' })).toHaveCount(0);
  await expect(dealer.getByRole('contentinfo')).toHaveCount(0);
  await menu.getByRole('link', { name: 'Settings' }).last().click();
  await expect(dealer.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  // A photo for people in a business (D-186): it replaces the initials at once.
  await dealer.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Your details/ }).click();
  await dealer.locator('input[type=file][name=photo]').setInputFiles('public/images/mechanic.webp');
  await expect(dealer.getByRole('status')).toContainText('Photo saved');
  await expect(dealer.getByRole('button', { name: 'Change photo' })).toBeVisible();
  await expect(dealer.getByRole('button', { name: /^Your details/ }).locator('img[src^="/pictures/"]')).toBeAttached();
  await dealer.getByRole('link', { name: 'Back', exact: true }).click();
  await dealer.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: /^Appearance/ }).click();
  await dealer.getByRole('button', { name: 'Appearance: Same as device' }).click();
  await dealer.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click();
  await expect(dealer.locator('html')).toHaveAttribute('data-theme', 'dark');
  await dealer.getByRole('button', { name: 'Appearance: Dark' }).click();
  await dealer.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Light' }).click();
  // On a phone: Back to the Settings menu, then Back to the page.
  await dealer.getByRole('link', { name: 'Back', exact: true }).click();
  await expect(dealer.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await dealer.getByRole('link', { name: 'Back', exact: true }).click();
  await a11y(dealer);

  // A known car, by plate: a Ugandan used car needs its mileage now (D-163), and a mileage needs an odometer photo.
  await openAdd();
  await dealer.getByLabel('Number plate').fill('uba 905t');
  await dealer.getByLabel('Asking price (UGX) *').fill('25,500,000');
  await dealer.getByRole('radio', { name: /^Ugandan used/ }).check();
  await dealer.getByRole('button', { name: 'Add the car' }).click();
  await expect(dealer.getByText('Add the mileage now, with a photo of the odometer.')).toBeVisible();
  await openAdd();
  await dealer.getByLabel('Number plate').fill('uba 905t');
  await dealer.getByLabel('Asking price (UGX) *').fill('25,500,000');
  await dealer.getByRole('radio', { name: /^Ugandan used/ }).check();
  await dealer.getByLabel('Mileage now (km)').fill('150000');
  await dealer.getByRole('button', { name: 'Add the car' }).click();
  await expect(dealer.getByText('Add a photo of the odometer with the mileage.')).toBeVisible();
  await openAdd();
  await dealer.getByLabel('Number plate').fill('uba 905t');
  await dealer.getByLabel('Asking price (UGX) *').fill('25,500,000');
  await dealer.getByRole('radio', { name: /^Ugandan used/ }).check();
  await dealer.getByLabel('Mileage now (km)').fill('150000');
  await dealer.getByLabel('Odometer photo').setInputFiles({ name: 'odo.png', mimeType: 'image/png', buffer: testPhoto(`dealer odometer ${stamp}`) });
  await dealer.getByRole('button', { name: 'Add the car' }).click();
  await expect(dealer.getByRole('status')).toContainText('It is now in SAZO with its listing');
  await expect(dealer.getByRole('region', { name: 'What SAZO records show' })).toBeVisible();

  // A car still on its way from Japan: make and model now, chassis number later.
  await dealer.goto(listUrl);
  await openAdd();
  await dealer.getByLabel('Make', { exact: true }).fill('toyota');
  await dealer.getByLabel('Model', { exact: true }).fill('harrier');
  await dealer.getByLabel('Year', { exact: true }).fill('2018');
  // SAZO fills the kind of car in from the model (D-148).
  await expect(dealer.getByLabel('Kind of car *')).toHaveValue('suv');
  await expect(dealer.getByText('Filled in from the model. Change it if it is wrong.')).toBeVisible();
  await dealer.getByLabel('Asking price (UGX) *').fill('75000000');
  await dealer.getByLabel('Where is it now?').selectOption('shipping');
  // Imported used, still on the ship: no plate or chassis number yet, so the mileage comes later.
  await dealer.getByRole('radio', { name: /^Imported used/ }).check();
  await dealer.getByLabel('Photos of the car').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: testPhoto(`harrier front ${stamp}`) });
  await dealer.getByRole('button', { name: 'Add the car' }).click();
  await expect(dealer.getByRole('status')).toContainText('Add the number plate or chassis number when you have it');
  await expect(dealer.getByRole('heading', { name: '2018 Toyota Harrier' })).toBeVisible();
  await expect(dealer.getByRole('img', { name: '2018 Toyota Harrier, main photo' })).toBeVisible();
  const linkForm = dealer.getByRole('region', { name: 'Add the plate or chassis number' });
  await linkForm.getByLabel(/Chassis number or VIN/).fill(`ZSU60-${stamp}`);
  await linkForm.getByLabel('Number plate').fill('UBX 777Q');
  await linkForm.getByRole('button', { name: 'Link to SAZO' }).click();
  await expect(dealer.getByRole('status')).toContainText('Linked');
  await expect(dealer.getByText('Not yet confirmed')).toBeVisible();


  // The customs bond deadline the dealer was given.
  const inTen = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  const bond = dealer.getByRole('region', { name: 'Customs bond' });
  await bond.getByLabel('Customs status').selectOption('in_bond');
  await bond.getByLabel('Bond deadline').fill(inTen);
  await bond.getByRole('button', { name: 'Save' }).click();
  await expect(dealer.getByText(/Bond deadline .*, 10 days left/)).toBeVisible();

  // Import costs in their own currency (managers only).
  const costs = dealer.getByRole('region', { name: 'Costs', exact: true });
  await costs.getByLabel('Amount', { exact: true }).fill('1500');
  await costs.getByLabel('Currency').selectOption('USD');
  await costs.getByLabel(/Rate to UGX/).fill('3,700');
  await costs.getByLabel('What was it for?').selectOption('freight_insurance');
  await costs.getByRole('button', { name: 'Add the cost' }).click();
  await expect(dealer.getByRole('status')).toContainText('Cost added');
  await expect(dealer.getByRole('region', { name: 'Costs', exact: true })).toContainText('5,550,000');

  // Open to brokers with a fixed commission.
  const brokers = dealer.getByRole('region', { name: 'Brokers' });
  await brokers.getByLabel('Commission').selectOption('fixed');
  await brokers.getByLabel('Amount (UGX)').fill('500,000');
  await brokers.getByRole('button', { name: 'Save' }).click();
  await expect(dealer.getByRole('status')).toContainText('Broker terms saved');
  await a11y(dealer);
  await shot(dealer, 'dealer-car');

  // Share the car on WhatsApp; a buyer opens the page and asks about it.
  const share = dealer.getByRole('region', { name: 'Share the car' });
  await share.getByLabel('Where will you share it?').selectOption('whatsapp');
  await share.getByRole('button', { name: 'Make a link' }).click();
  await expect(dealer.getByText('Your WhatsApp link is ready')).toBeVisible();
  const carLink = (await dealer.locator('#share p.sazo-id').textContent())!;
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(carLink);
  await expect(visitor.getByRole('heading', { name: '2018 Toyota Harrier' })).toBeVisible();
  await expect(visitor.getByText(`For sale at ${NAME}`)).toBeVisible();
  await expect(visitor.getByRole('img', { name: /photo 1 of 1/ })).toBeVisible();
  await expect(visitor.getByRole('region', { name: 'What SAZO records show' })).toBeVisible();
  await a11y(visitor);
  await visitor.getByLabel('Your name').fill('Peter Okello');
  await visitor.getByLabel('Phone number').fill('0701 234 567');
  await visitor.getByLabel(/I agree that the seller may contact me/).check();
  await visitor.getByRole('button', { name: 'Send' }).click();
  await expect(visitor.getByRole('status')).toContainText(`${NAME} will contact you`);
  await shot(visitor, 'car-page');

  await dealer.goto(`${listUrl}/enquiries`);
  const enq = dealer.getByRole('listitem').filter({ hasText: 'Peter Okello' });
  await expect(enq).toContainText('2018 Toyota Harrier');
  // An enquiry opens with all its details beside the side bar.
  await enq.getByRole('link').click();
  const lead = dealer.getByRole('region', { name: 'Enquiry from Peter Okello' });
  await expect(lead).toContainText('0701 234 567');
  // Option B (4 Nov 2026): the next stage is one button under the progress line.
  await expect(lead.getByRole('list', { name: 'Stages' }).getByRole('listitem').first()).toHaveAttribute('aria-current', 'step');
  await lead.getByRole('button', { name: 'Move to Viewing' }).click();
  await expect(dealer.getByRole('status')).toContainText('Enquiry moved');
  await expect(dealer.getByRole('region', { name: 'Enquiry from Peter Okello' })).toContainText('Viewing');
  await a11y(dealer);
  await shot(dealer, 'dealer-enquiries');

  await dealer.goto(listUrl);
  const row = dealer.getByRole('listitem').filter({ hasText: 'UBA 905T' });
  await expect(row).toContainText('UGX 25.5M');
  await shot(dealer, 'dealer-stock');

  // A car opens with all its details beside the side bar: new price, then a link for a buyer.
  await row.getByRole('link').click();
  const car = dealer.getByRole('main');
  await expect(car.getByRole('region', { name: 'Photos' })).toBeVisible();
  // What SAZO records show is a checklist of the seven questions, each with what the records say (8 Nov 2026).
  const checklist = car.getByRole('region', { name: 'What SAZO records show' }).getByRole('listitem');
  await expect(checklist).toHaveCount(7);
  await expect(checklist.filter({ hasText: 'Identity' })).toContainText(/Consistent|Worth a closer look|Serious|Not available/);
  // The full SAZO report opens beside the side bar as a second tab, not on the buyers' page (option A, 28 Oct 2026).
  await car.getByRole('link', { name: 'Open the full SAZO report' }).click();
  await expect(dealer).toHaveURL(/\/dealer\/[0-9a-f-]+\/car\/[0-9a-f-]+\?tab=report$/);
  await expect(dealer.getByRole('navigation', { name: 'Dealer' }).first()).toBeAttached();
  await expect(dealer.getByRole('link', { name: 'SAZO report' })).toHaveAttribute('aria-current', 'page');
  await expect(dealer.getByRole('heading', { name: 'About this car' })).toBeVisible();
  await expect(dealer.getByRole('navigation', { name: 'Questions' })).toBeVisible();
  await expect(dealer.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
  // Only the dealer's buttons, and none of them leave the console (28 Oct 2026).
  const hero = dealer.getByRole('region', { name: 'This car' });
  for (const gone of ['Save this car', 'Saved', 'This is my car']) await expect(hero.getByRole('button', { name: gone, exact: true })).toHaveCount(0);
  await hero.getByRole('button', { name: 'Book an inspection' }).click();
  await expect(dealer.getByRole('dialog', { name: 'Book an inspection' })).toBeVisible();
  await dealer.getByRole('dialog', { name: 'Book an inspection' }).getByRole('button', { name: 'Close' }).click();
  await hero.getByRole('link', { name: 'Compare' }).click();
  await expect(dealer.getByRole('heading', { name: 'Compare', exact: true })).toBeVisible();
  await expect(dealer).toHaveURL(/\/dealer\/.*view=compare/);
  await dealer.getByRole('navigation', { name: 'Report views' }).getByRole('link', { name: 'Records' }).click();
  await expect(dealer.getByRole('heading', { name: 'Every record' })).toBeVisible();
  await expect(dealer).toHaveURL(/tab=report&view=records/);
  await dealer.getByRole('link', { name: 'The car', exact: true }).click();
  await expect(car.getByRole('region', { name: 'Photos' })).toBeVisible();
  await car.getByText('Change price').click();
  await car.getByLabel(/New asking price/).fill('24000000');
  await car.locator('form', { has: dealer.getByLabel(/New asking price/) }).getByRole('button', { name: 'Save' }).click();
  await expect(dealer.getByRole('status')).toContainText('Price updated');
  await expect(car).toContainText('UGX 24M');
  await car.getByRole('button', { name: 'Report link for a buyer' }).click();
  await expect(dealer.getByRole('heading', { name: 'Your link is ready' })).toBeVisible();
  const link = await dealer.locator('p.sazo-id').first().textContent();
  const buyer = await (await browser.newContext()).newPage();
  await buyer.goto(link!);
  await expect(buyer.getByText('UBA 905T').first()).toBeVisible();

  // Sold on instalments (D-146): the sale price stays private; the plan and payments open beside the side bar.
  await dealer.goBack();
  // Remove asks first (D-170): "Keep it" has focus, and keeping it leaves the car in stock.
  await car.getByRole('button', { name: /without a sale/ }).click();
  const ask = dealer.getByRole('dialog', { name: 'Remove this car from your stock?' });
  await expect(ask).toContainText('It leaves Cars for sale. Its SAZO records stay.');
  await expect(ask.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await ask.getByRole('button', { name: 'Keep it' }).click();
  await expect(ask).toBeHidden();
  await car.getByRole('button', { name: 'Mark as sold' }).click();
  const sale = dealer.getByRole('dialog', { name: 'Mark as sold' });
  await sale.getByLabel(/Sold for/).fill('23,000,000');
  await sale.getByLabel("Buyer's name").fill('sarah kemigisha');
  await sale.getByLabel("Buyer's phone").fill(`0774${stamp.slice(-6)}`);
  await sale.getByText('Instalments', { exact: true }).click();
  await sale.getByLabel("Buyer's National ID number (NIN)").fill(`CF${stamp.slice(-6)}12ABCD`.slice(0, 14).padEnd(14, 'A'));
  await sale.getByLabel('Deposit (UGX)').fill('5,000,000');
  await sale.getByLabel('Number of months', { exact: true }).fill('6');
  await sale.getByLabel('First due date').fill(new Date(Date.now() + 3 * 3600_000 + 10 * 86_400_000).toISOString().slice(0, 10)); // in 10 days
  // How the buyer pays (D-190): the balance after the deposit, split into the months given.
  const pays = sale.getByRole('region', { name: 'How the buyer pays' });
  await expect(pays).toContainText('Balance to pay18,000,000');
  await expect(pays).toContainText('3,000,000 × 6 months');
  // Or from what the buyer can pay each month: SAZO works out the months, the last one takes what is left.
  await sale.getByText('By monthly amount', { exact: true }).click();
  await sale.getByLabel('Each month (UGX)').fill('4,000,000');
  await expect(pays).toContainText('4,000,000 × 4, then 2,000,000');
  await pays.getByText('See all 6 payments').click();
  await expect(pays.getByRole('row')).toHaveCount(6);
  await a11y(dealer);
  await sale.getByText('By number of months', { exact: true }).click();
  await expect(pays).toContainText('3,000,000 × 6 months');
  await sale.getByText('MTN MoMo').click();
  await a11y(dealer);
  await shot(dealer, 'dealer-sell');
  await sale.getByRole('button', { name: 'Save the sale' }).click();
  await expect(dealer.getByRole('status')).toContainText('Sale recorded');
  await expect(dealer.getByRole('heading', { name: /UBA 905T/ })).toBeVisible();
  await expect(dealer.getByRole('main')).toContainText('Sold to Sarah Kemigisha');
  // The sale's tabs (D-187): the plan first, with what each payment is, what was paid, what is left and the days left.
  const saleTabs = dealer.getByRole('navigation', { name: 'This sale' });
  await expect(saleTabs.getByRole('link', { name: /^Plan/ })).toHaveAttribute('aria-current', 'page');
  const deposit = dealer.getByRole('row').filter({ hasText: 'Deposit' });
  await expect(deposit).toContainText('5,000,000');
  await expect(deposit).toContainText('0 days');
  await expect(deposit).toContainText('Paid');
  await expect(dealer.getByRole('row').nth(2)).toContainText('10 days'); // payment 1 (the header row first, then the deposit)
  await a11y(dealer);
  await shot(dealer, 'dealer-payments-car');
  await saleTabs.getByRole('link', { name: /^Balance/ }).click();
  await expect(dealer).toHaveURL(/tab=balance/);
  await expect(dealer.getByRole('main')).toContainText('UGX 18M still owed');
  await a11y(dealer);
  await saleTabs.getByRole('link', { name: /^Plan/ }).click();
  // A payment, with its receipt.
  await dealer.getByRole('button', { name: 'Record a payment' }).click();
  const pay = dealer.getByRole('dialog', { name: 'Record a payment' });
  await expect(pay.getByLabel('Amount (UGX)')).toHaveValue('3000000');
  await pay.getByLabel('Amount (UGX)').fill('1,000,000'); // paying in bits is fine
  await pay.getByLabel('How was it paid?').selectOption('cash');
  await pay.getByRole('button', { name: 'Save and send receipt' }).click();
  await expect(dealer.getByRole('status')).toContainText('Receipt R-0002 was sent to the buyer by SMS');
  // Part of payment 1 is paid: yellow Part paid, with what is left of it.
  const first = dealer.getByRole('row').nth(2);
  await expect(first).toContainText('Part paid');
  await expect(first).toContainText('2,000,000');
  await expect(dealer.getByRole('navigation', { name: 'This sale' }).getByRole('link', { name: /^Balance/ })).toContainText('UGX 17M');
  await saleTabs.getByRole('link', { name: /^Received/ }).click();
  await expect(dealer.getByRole('heading', { name: 'Payments received' })).toBeVisible();
  await a11y(dealer);
  await dealer.getByRole('link', { name: 'Receipt' }).first().click();
  await expect(dealer.getByRole('heading', { name: 'R-0002' })).toBeVisible();
  // The dealer's logo (added above) is on the receipt, which prints with it (D-188).
  await expect(dealer.locator('article[aria-labelledby="rc-h"] img[src^="/pictures/"]')).toBeVisible();
  await expect(dealer.getByRole('main')).toContainText('UGX 1,000,000');
  // The dashboard: cards that open each part, and sales by month.
  await dealer.goto(`${listUrl}/dashboard`);
  await expect(dealer.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
  await expect(dealer.getByRole('link', { name: /Still owed to you UGX 17M/ })).toBeVisible();
  await expect(dealer.getByRole('img', { name: /Sales value in UGX by month/ })).toBeVisible();
  await a11y(dealer);
  await shot(dealer, 'dealer-dashboard');
  await dealer.getByRole('link', { name: /Still owed to you/ }).click();
  await expect(dealer.getByRole('heading', { name: 'Payments', level: 1 })).toBeVisible();
  await expect(dealer.getByRole('list', { name: 'Sales' })).toContainText('Sarah Kemigisha');
  await expect(dealer.getByRole('list', { name: 'Sales' })).toContainText('payment 1 of 6');
  await a11y(dealer);
  // Due soon: her first monthly payment is due in 10 days, so not within 7 days, but within 14.
  await dealer.getByRole('navigation', { name: 'Show' }).getByRole('link', { name: 'Due soon' }).click();
  await expect(dealer.getByText('Nothing due in the next 7 days.')).toBeVisible();
  await dealer.getByRole('navigation', { name: 'Due within' }).getByRole('link', { name: '14 days' }).click();
  await expect(dealer.getByRole('list', { name: 'Sales' })).toContainText('Sarah Kemigisha');
  await dealer.getByText(/^Sort by:/).click();
  await dealer.getByRole('navigation', { name: 'Sort by' }).getByRole('link', { name: 'Balance left' }).click();
  await expect(dealer).toHaveURL(/show=due&sort=balance&within=14/);
  await expect(dealer.getByText('Sort by: Balance left')).toBeVisible();
  await a11y(dealer);
  await dealer.goto(`${listUrl}?show=sold`);
  const sold = dealer.getByRole('listitem').filter({ hasText: 'UBA 905T' });
  await expect(sold).toContainText('Sold');
  await expect(sold).toContainText('UGX 23M');
  // Sold is its own page (5 Nov 2026): its own title, no Add a car, and no For sale / Sold switch.
  await expect(dealer.getByRole('heading', { name: `${NAME}: cars sold` })).toBeVisible();
  await expect(dealer.getByRole('main').getByRole('link', { name: 'Add a car' })).toHaveCount(0);
  await expect(sold).toContainText('Ugandan used');
  await dealer.goto(listUrl);
  // Category tabs and a search that changes the list as you type (D-163), with no button to press.
  const tabs = dealer.getByRole('navigation', { name: 'Category' });
  await tabs.getByRole('link', { name: /^Imported used/ }).click();
  await expect(dealer).toHaveURL(/cat=foreign_used/);
  await expect(dealer.getByRole('listitem').filter({ hasText: 'Toyota Harrier' })).toBeVisible();
  await expect(dealer.getByRole('listitem').filter({ hasText: 'UBR 314W' })).toHaveCount(0);
  await tabs.getByRole('link', { name: /^All/ }).click();
  await dealer.getByRole('searchbox', { name: 'Search plate, make or model' }).pressSequentially('ubr314', { delay: 40 });
  await expect(dealer).toHaveURL(/q=ubr314/);
  await expect(dealer.getByText(/1 car matches/)).toBeVisible();
  await expect(dealer.getByRole('listitem').filter({ hasText: 'UBR 314W' })).toBeVisible();
  await expect(dealer.getByRole('listitem').filter({ hasText: 'Toyota Harrier' })).toHaveCount(0);
  await expect(dealer.getByRole('searchbox', { name: 'Search plate, make or model' })).toBeFocused();
  await dealer.getByRole('button', { name: 'Clear the search' }).click();
  await expect(dealer).not.toHaveURL(/q=/);
  await expect(dealer.getByRole('listitem').filter({ hasText: 'Toyota Harrier' })).toBeVisible();

  // A salesperson, from Team in the side bar (4 Nov 2026: Cars for sale holds only the cars).
  await expect(dealer.getByRole('region', { name: 'Your team' })).toHaveCount(0);
  await expect(dealer.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0);
  await dealer.getByRole('navigation', { name: 'Dealer' }).getByRole('link', { name: /^Team/ }).click();
  await expect(dealer.getByRole('heading', { name: `${NAME}: team` })).toBeVisible();
  await dealer.getByLabel('Name', { exact: true }).fill('Sam Sales');
  await dealer.getByLabel('Phone', { exact: true }).fill(`0772${stamp.slice(-6)}`);
  await dealer.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dealer.getByRole('status')).toContainText('Sam Sales can now sign in');
  await expect(dealer.getByRole('region', { name: 'Your team' })).toContainText('Sam Sales');

  // A private chat with him (D-177): the new chat button at the bottom of Messages, then his name.
  await dealer.getByRole('navigation', { name: 'Dealer' }).getByRole('link', { name: /^Messages/ }).click();
  await dealer.getByRole('link', { name: 'New chat' }).click();
  await expect(dealer.getByRole('heading', { level: 1, name: 'New chat' })).toBeVisible();
  const team = dealer.getByRole('list', { name: 'Your team' });
  await expect(team).toContainText(`${NAME} team`);
  await dealer.getByLabel('Search your team').fill('sales');
  await team.getByRole('button', { name: /Sam Sales|Sales Sam/ }).click();
  await expect(dealer.getByText('Only you two see this chat')).toBeVisible();
  await expect(dealer.getByText(/seen only by you and/)).toBeVisible();
  await dealer.getByLabel('Message', { exact: true }).fill('welcome to the team, Sam.');
  await dealer.getByRole('button', { name: 'Send' }).click();
  await expect(dealer.getByRole('list', { name: 'Messages' }).getByRole('listitem').last()).toContainText('Welcome to the team, Sam.');
  await a11y(dealer);
  await dealer.getByRole('link', { name: 'Back to your chats' }).click();
  const chats = dealer.getByRole('navigation', { name: 'Conversations' });
  await expect(chats.getByRole('link', { name: /Your team · private/ })).toContainText('Welcome to the team, Sam.');
  // Starting it again reopens the same chat.
  await dealer.getByRole('link', { name: 'New chat' }).click();
  await dealer.getByRole('list', { name: 'Your team' }).getByRole('link', { name: /Sam Sales|Sales Sam/ }).click();
  await expect(dealer.getByRole('list', { name: 'Messages' })).toContainText('Welcome to the team, Sam.');

  // A car SAZO has never seen, by its plate only: it is added to SAZO, not refused (D-130).
  await dealer.goto(listUrl);
  await openAdd();
  await dealer.getByLabel('Make', { exact: true }).fill('nissan');
  await dealer.getByLabel('Model', { exact: true }).fill('note');
  await dealer.getByLabel('Number plate').fill(`UBY ${String(stamp).slice(-3)}N`);
  await dealer.getByLabel('Asking price (UGX) *').fill('18000000');
  await dealer.getByRole('radio', { name: /^New/ }).check();
  await dealer.getByRole('button', { name: 'Add the car' }).click();
  await expect(dealer.getByRole('status')).toContainText('It is now in SAZO with its listing');
  await expect(dealer.getByRole('region', { name: 'What SAZO records show' })).toBeVisible();

  // Many cars at once from an Excel file (D-131): every row is checked first, then the ready ones are added.
  await dealer.goto(listUrl);
  await dealer.getByRole('link', { name: 'Add many cars' }).first().click();
  await expect(dealer.getByRole('heading', { name: 'Add many cars from a file' })).toBeVisible();
  const template = await dealer.request.get(dealer.url().replace(/\/import.*$/, '/import/template.xlsx'));
  expect(template.headers()['content-type']).toContain('spreadsheetml');
  const sheet = await writeXlsxFile([
    ['Make', 'Model', 'Year', 'Chassis number or VIN', 'Asking price (UGX)', 'Where is it now', 'Cost currency', 'Rate to UGX', 'Car price (purchase or auction)'].map((value) => ({ value })),
    ['Toyota', 'Premio', 2016, `NZT260-${stamp}`, 42000000, 'In the bond', 'USD', 3700, 6200].map((value) => ({ value })),
    ['Honda', 'Fit', 2014, '', '', 'Shipping', '', '', ''].map((value) => ({ value })),
  ]).toBuffer();
  await dealer.getByLabel('Excel (.xlsx) or CSV file').setInputFiles({ name: 'shipment.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: sheet });
  await dealer.getByRole('button', { name: 'Check the file' }).click();
  const rows = dealer.getByRole('list', { name: 'Rows in the file' });
  await expect(rows.getByRole('listitem').filter({ hasText: 'Premio' })).toContainText('Ready');
  await expect(rows.getByRole('listitem').filter({ hasText: 'Fit' })).toContainText('Asking price is missing');
  await a11y(dealer);
  await shot(dealer, 'dealer-import');
  await dealer.getByRole('button', { name: 'Add the 1 ready car' }).click();
  await expect(dealer.getByRole('status')).toContainText('1 car added');
  await rows.getByRole('link', { name: 'Added: open' }).click();
  await expect(dealer.getByRole('heading', { name: /Toyota Premio/ })).toBeVisible();
  await expect(dealer.getByRole('region', { name: 'Costs', exact: true })).toContainText('22,940,000');

  // Alerts (4 Nov 2026): their own item in the side bar, opened beside it; red = act now, yellow = check soon,
  // green when there is nothing. Not on the Cars for sale page any more.
  await dealer.goto(listUrl);
  await expect(dealer.getByText(/serious finding in (its|their) records/)).toHaveCount(0);
  await dealer.getByRole('navigation', { name: 'Dealer' }).getByRole('link', { name: /^Alerts/ }).click();
  await expect(dealer.getByRole('heading', { name: `${NAME}: alerts` })).toBeVisible();
  await expect(dealer.getByText('Act now').or(dealer.getByText('All clear')).first()).toBeVisible();
  // Choosing an alert opens what is wrong and where to fix it beside the list.
  const anAlert = dealer.getByRole('main').getByRole('listitem').getByRole('link').first();
  if (await anAlert.count()) {
    await anAlert.click();
    await expect(dealer).toHaveURL(/\/alerts\?alert=/);
    await expect(dealer.getByRole('heading', { name: 'What is wrong' })).toBeVisible();
    await expect(dealer.getByRole('heading', { name: /^Where to fix it/ })).toBeVisible();
  }
  await a11y(dealer);

  // Signing in again with nowhere particular to go lands the approved dealer on their dashboard (D-146).
  const again = await (await browser.newContext()).newPage();
  await signIn(again, OWNER);
  await expect(again).toHaveURL(new RegExp(`${listUrl.replace(/^https?:\/\/[^/]+/, '')}/dashboard$`));
  await expect(again.getByRole('heading', { name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
});
