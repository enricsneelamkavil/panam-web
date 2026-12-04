import type { IconSvgElement } from "@hugeicons/react";
import {
  Airplane01Icon,
  AirplaneTakeOffIcon,
  AppleIcon,
  BankIcon,
  BanknoteIcon,
  BedIcon,
  Book01Icon,
  BookOpen01Icon,
  Briefcase01Icon,
  Bus01Icon,
  CakeIcon,
  CircleIcon,
  ClothesIcon,
  Coffee01Icon,
  CookingPotIcon,
  CreditCardIcon,
  CrossIcon,
  CupSodaIcon,
  DropletIcon,
  DropletsIcon,
  Dumbbell01Icon,
  ElectricPlugsIcon,
  ElectricTowerIcon,
  EquipmentGymIcon,
  Film01Icon,
  FirstAidKitIcon,
  FuelIcon,
  GameController01Icon,
  GiftIcon,
  GraduationCapIcon,
  HamburgerIcon,
  HealthIcon,
  Home01Icon,
  HospitalIcon,
  House01Icon,
  LaptopIcon,
  LibraryIcon,
  Location01Icon,
  MoneyBagIcon,
  MusicNote01Icon,
  OfficeChairIcon,
  Package01Icon,
  PaintBrush01Icon,
  PiggyBankIcon,
  PillIcon,
  PizzaIcon,
  RestaurantIcon,
  School01Icon,
  Shirt01Icon,
  ShoppingBag01Icon,
  ShoppingBasketIcon,
  ShoppingCart01Icon,
  SofaIcon,
  StethoscopeIcon,
  Store01Icon,
  Tag01Icon,
  Train01Icon,
  TravelBagIcon,
  TShirtIcon,
  Tv01Icon,
  UtensilsCrossedIcon,
  WalletIcon,
  Wifi01Icon,
  WorkIcon,
  ZapIcon,
  SunriseIcon,
  Car01Icon,
  CarFrontIcon,
  CarIcon,

  CookBookIcon,
  GymnasticIcon,
  Hotel01Icon,
  Presentation01Icon,
  BankIcon as Bank01Icon,
} from "@hugeicons/core-free-icons";

export type CategoryIconGroup =
  | "Food"
  | "Shopping"
  | "Transport"
  | "Travel"
  | "Finance"
  | "Health"
  | "Entertainment"
  | "Home"
  | "Education"
  | "Work"
  | "Utilities"
  | "General";

export type CategoryIconOption = {
  id: string;
  label: string;
  group: CategoryIconGroup;
  aliases: readonly string[];
  icon: IconSvgElement;
};

export const HUGEICONS_PREFIX = "hugeicons:";

const options: readonly CategoryIconOption[] = [
  { id: `${HUGEICONS_PREFIX}RestaurantIcon`, label: "Restaurant", group: "Food", aliases: ["food", "meal", "eat", "dining"], icon: RestaurantIcon },
  { id: `${HUGEICONS_PREFIX}UtensilsCrossedIcon`, label: "Food", group: "Food", aliases: ["fork", "spoon", "meal"], icon: UtensilsCrossedIcon },
  { id: `${HUGEICONS_PREFIX}CookingPotIcon`, label: "Cooking", group: "Food", aliases: ["kitchen", "meal", "cook"], icon: CookingPotIcon },
  { id: `${HUGEICONS_PREFIX}AppleIcon`, label: "Fruit", group: "Food", aliases: ["apple", "healthy", "snack"], icon: AppleIcon },
  { id: `${HUGEICONS_PREFIX}HamburgerIcon`, label: "Burger", group: "Food", aliases: ["fast food", "meal", "sandwich"], icon: HamburgerIcon },
  { id: `${HUGEICONS_PREFIX}PizzaIcon`, label: "Pizza", group: "Food", aliases: ["slice", "italian"], icon: PizzaIcon },
  { id: `${HUGEICONS_PREFIX}CakeIcon`, label: "Cake", group: "Food", aliases: ["dessert", "birthday", "sweet"], icon: CakeIcon },
  { id: `${HUGEICONS_PREFIX}Coffee01Icon`, label: "Coffee", group: "Food", aliases: ["cafe", "drink", "breakfast"], icon: Coffee01Icon },
  { id: `${HUGEICONS_PREFIX}CupSodaIcon`, label: "Drink", group: "Food", aliases: ["cup", "beverage"], icon: CupSodaIcon },
  { id: `${HUGEICONS_PREFIX}SunriseIcon`, label: "Breakfast", group: "Food", aliases: ["morning", "meal"], icon: SunriseIcon },
  { id: `${HUGEICONS_PREFIX}ShoppingBag01Icon`, label: "Shopping bag", group: "Shopping", aliases: ["buy", "retail", "purchase"], icon: ShoppingBag01Icon },
  { id: `${HUGEICONS_PREFIX}ShoppingCart01Icon`, label: "Shopping cart", group: "Shopping", aliases: ["checkout", "grocery", "buy"], icon: ShoppingCart01Icon },
  { id: `${HUGEICONS_PREFIX}Store01Icon`, label: "Store", group: "Shopping", aliases: ["shop", "retail", "merchant"], icon: Store01Icon },
  { id: `${HUGEICONS_PREFIX}ShoppingBasketIcon`, label: "Grocery basket", group: "Shopping", aliases: ["grocery", "market", "food shopping"], icon: ShoppingBasketIcon },
  { id: `${HUGEICONS_PREFIX}ClothesIcon`, label: "Clothing", group: "Shopping", aliases: ["clothes", "apparel", "fashion"], icon: ClothesIcon },
  { id: `${HUGEICONS_PREFIX}TShirtIcon`, label: "T-shirt", group: "Shopping", aliases: ["shirt", "clothing", "apparel"], icon: TShirtIcon },
  { id: `${HUGEICONS_PREFIX}Shirt01Icon`, label: "Shirt", group: "Shopping", aliases: ["clothing", "apparel"], icon: Shirt01Icon },
  { id: `${HUGEICONS_PREFIX}GiftIcon`, label: "Gift", group: "Shopping", aliases: ["present", "donation"], icon: GiftIcon },
  { id: `${HUGEICONS_PREFIX}Package01Icon`, label: "Package", group: "Shopping", aliases: ["delivery", "shipping", "box"], icon: Package01Icon },
  { id: `${HUGEICONS_PREFIX}Tag01Icon`, label: "Tag", group: "Shopping", aliases: ["label", "sale", "price"], icon: Tag01Icon },
  { id: `${HUGEICONS_PREFIX}Car01Icon`, label: "Car", group: "Transport", aliases: ["auto", "vehicle", "travel"], icon: Car01Icon },
  { id: `${HUGEICONS_PREFIX}CarFrontIcon`, label: "Car front", group: "Transport", aliases: ["auto", "vehicle", "driving"], icon: CarFrontIcon },
  { id: `${HUGEICONS_PREFIX}CarIcon`, label: "Vehicle", group: "Transport", aliases: ["car", "auto"], icon: CarIcon },
  { id: `${HUGEICONS_PREFIX}FuelIcon`, label: "Fuel", group: "Transport", aliases: ["gas", "petrol", "diesel"], icon: FuelIcon },
  { id: `${HUGEICONS_PREFIX}Bus01Icon`, label: "Bus", group: "Transport", aliases: ["public transport", "transit"], icon: Bus01Icon },
  { id: `${HUGEICONS_PREFIX}Train01Icon`, label: "Train", group: "Transport", aliases: ["rail", "transit", "travel"], icon: Train01Icon },
  { id: `${HUGEICONS_PREFIX}Location01Icon`, label: "Location", group: "Transport", aliases: ["map", "pin", "travel"], icon: Location01Icon },
  { id: `${HUGEICONS_PREFIX}Airplane01Icon`, label: "Flight", group: "Travel", aliases: ["plane", "air travel", "vacation"], icon: Airplane01Icon },
  { id: `${HUGEICONS_PREFIX}AirplaneTakeOffIcon`, label: "Air travel", group: "Travel", aliases: ["plane", "flight", "departure"], icon: AirplaneTakeOffIcon },
  { id: `${HUGEICONS_PREFIX}TravelBagIcon`, label: "Luggage", group: "Travel", aliases: ["suitcase", "bag", "travel"], icon: TravelBagIcon },
  { id: `${HUGEICONS_PREFIX}Hotel01Icon`, label: "Hotel", group: "Travel", aliases: ["accommodation", "stay", "vacation"], icon: Hotel01Icon },
  { id: `${HUGEICONS_PREFIX}CreditCardIcon`, label: "Credit card", group: "Finance", aliases: ["card", "payment", "debt"], icon: CreditCardIcon },
  { id: `${HUGEICONS_PREFIX}BanknoteIcon`, label: "Cash", group: "Finance", aliases: ["money", "banknote", "currency"], icon: BanknoteIcon },
  { id: `${HUGEICONS_PREFIX}WalletIcon`, label: "Wallet", group: "Finance", aliases: ["money", "payment"], icon: WalletIcon },
  { id: `${HUGEICONS_PREFIX}MoneyBagIcon`, label: "Money bag", group: "Finance", aliases: ["savings", "money"], icon: MoneyBagIcon },
  { id: `${HUGEICONS_PREFIX}PiggyBankIcon`, label: "Savings", group: "Finance", aliases: ["piggy bank", "money", "save"], icon: PiggyBankIcon },
  { id: `${HUGEICONS_PREFIX}BankIcon`, label: "Bank", group: "Finance", aliases: ["account", "finance", "loan"], icon: BankIcon },
  { id: `${HUGEICONS_PREFIX}Bank01Icon`, label: "Banking", group: "Finance", aliases: ["bank", "account"], icon: Bank01Icon },
  { id: `${HUGEICONS_PREFIX}StethoscopeIcon`, label: "Doctor", group: "Health", aliases: ["medical", "health", "clinic"], icon: StethoscopeIcon },
  { id: `${HUGEICONS_PREFIX}HospitalIcon`, label: "Hospital", group: "Health", aliases: ["medical", "clinic"], icon: HospitalIcon },
  { id: `${HUGEICONS_PREFIX}HealthIcon`, label: "Health", group: "Health", aliases: ["medical", "wellness"], icon: HealthIcon },
  { id: `${HUGEICONS_PREFIX}CrossIcon`, label: "Medical", group: "Health", aliases: ["health", "clinic", "first aid"], icon: CrossIcon },
  { id: `${HUGEICONS_PREFIX}PillIcon`, label: "Medicine", group: "Health", aliases: ["pharmacy", "pill", "drug"], icon: PillIcon },
  { id: `${HUGEICONS_PREFIX}FirstAidKitIcon`, label: "First aid", group: "Health", aliases: ["medical", "health", "kit"], icon: FirstAidKitIcon },
  { id: `${HUGEICONS_PREFIX}Dumbbell01Icon`, label: "Fitness", group: "Health", aliases: ["gym", "workout", "exercise"], icon: Dumbbell01Icon },
  { id: `${HUGEICONS_PREFIX}EquipmentGymIcon`, label: "Gym", group: "Health", aliases: ["fitness", "workout", "training"], icon: EquipmentGymIcon },
  { id: `${HUGEICONS_PREFIX}GymnasticIcon`, label: "Exercise", group: "Health", aliases: ["fitness", "gym", "sport"], icon: GymnasticIcon },
  { id: `${HUGEICONS_PREFIX}MusicNote01Icon`, label: "Music", group: "Entertainment", aliases: ["song", "audio"], icon: MusicNote01Icon },
  { id: `${HUGEICONS_PREFIX}Film01Icon`, label: "Movie", group: "Entertainment", aliases: ["film", "cinema"], icon: Film01Icon },
  { id: `${HUGEICONS_PREFIX}GameController01Icon`, label: "Games", group: "Entertainment", aliases: ["gaming", "controller"], icon: GameController01Icon },
  { id: `${HUGEICONS_PREFIX}Tv01Icon`, label: "Television", group: "Entertainment", aliases: ["tv", "screen", "video"], icon: Tv01Icon },
  { id: `${HUGEICONS_PREFIX}PaintBrush01Icon`, label: "Art", group: "Entertainment", aliases: ["paint", "creative", "design"], icon: PaintBrush01Icon },
  { id: `${HUGEICONS_PREFIX}CookBookIcon`, label: "Cooking hobby", group: "Entertainment", aliases: ["cook", "kitchen", "hobby"], icon: CookBookIcon },
  { id: `${HUGEICONS_PREFIX}Home01Icon`, label: "Home", group: "Home", aliases: ["house", "home"], icon: Home01Icon },
  { id: `${HUGEICONS_PREFIX}House01Icon`, label: "House", group: "Home", aliases: ["home", "property"], icon: House01Icon },
  { id: `${HUGEICONS_PREFIX}SofaIcon`, label: "Furniture", group: "Home", aliases: ["sofa", "living room"], icon: SofaIcon },
  { id: `${HUGEICONS_PREFIX}BedIcon`, label: "Bed", group: "Home", aliases: ["sleep", "bedroom"], icon: BedIcon },
  { id: `${HUGEICONS_PREFIX}CookingPotIcon`, label: "Kitchen", group: "Home", aliases: ["cooking", "appliance"], icon: CookingPotIcon },
  { id: `${HUGEICONS_PREFIX}School01Icon`, label: "School", group: "Education", aliases: ["education", "study"], icon: School01Icon },
  { id: `${HUGEICONS_PREFIX}GraduationCapIcon`, label: "Graduation", group: "Education", aliases: ["university", "degree", "school"], icon: GraduationCapIcon },
  { id: `${HUGEICONS_PREFIX}Book01Icon`, label: "Book", group: "Education", aliases: ["reading", "education"], icon: Book01Icon },
  { id: `${HUGEICONS_PREFIX}BookOpen01Icon`, label: "Study", group: "Education", aliases: ["book", "learning"], icon: BookOpen01Icon },
  { id: `${HUGEICONS_PREFIX}LibraryIcon`, label: "Library", group: "Education", aliases: ["books", "education"], icon: LibraryIcon },
  { id: `${HUGEICONS_PREFIX}Briefcase01Icon`, label: "Work", group: "Work", aliases: ["job", "office", "business"], icon: Briefcase01Icon },
  { id: `${HUGEICONS_PREFIX}WorkIcon`, label: "Business", group: "Work", aliases: ["work", "office", "job"], icon: WorkIcon },
  { id: `${HUGEICONS_PREFIX}LaptopIcon`, label: "Laptop", group: "Work", aliases: ["computer", "office", "technology"], icon: LaptopIcon },
  { id: `${HUGEICONS_PREFIX}OfficeChairIcon`, label: "Office", group: "Work", aliases: ["work", "chair", "office"], icon: OfficeChairIcon },
  { id: `${HUGEICONS_PREFIX}Presentation01Icon`, label: "Presentation", group: "Work", aliases: ["business", "work", "meeting"], icon: Presentation01Icon },
  { id: `${HUGEICONS_PREFIX}ZapIcon`, label: "Electricity", group: "Utilities", aliases: ["power", "energy", "bill"], icon: ZapIcon },
  { id: `${HUGEICONS_PREFIX}ElectricTowerIcon`, label: "Power", group: "Utilities", aliases: ["electricity", "energy"], icon: ElectricTowerIcon },
  { id: `${HUGEICONS_PREFIX}ElectricPlugsIcon`, label: "Plug", group: "Utilities", aliases: ["electricity", "socket", "power"], icon: ElectricPlugsIcon },
  { id: `${HUGEICONS_PREFIX}DropletIcon`, label: "Water", group: "Utilities", aliases: ["drop", "water bill"], icon: DropletIcon },
  { id: `${HUGEICONS_PREFIX}DropletsIcon`, label: "Water usage", group: "Utilities", aliases: ["water", "drop"], icon: DropletsIcon },
  { id: `${HUGEICONS_PREFIX}Wifi01Icon`, label: "Internet", group: "Utilities", aliases: ["wifi", "network", "bill"], icon: Wifi01Icon },
  { id: `${HUGEICONS_PREFIX}CircleIcon`, label: "General", group: "General", aliases: ["circle", "other", "miscellaneous"], icon: CircleIcon },
];

const grouped = new Map<CategoryIconGroup, CategoryIconOption[]>();
for (const option of options) {
  const items = grouped.get(option.group) ?? [];
  items.push(option);
  grouped.set(option.group, items);
}

export const CATEGORY_ICON_GROUPS = [...grouped.entries()].map(([group, icons]) => ({ group, icons }));
export const CATEGORY_ICON_OPTIONS = options;
export const HUGEICONS_REGISTRY = Object.fromEntries(options.map((option) => [option.id, option.icon])) as Record<string, IconSvgElement>;
