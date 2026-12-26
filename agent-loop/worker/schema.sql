CREATE TABLE IF NOT EXISTS niches(id INTEGER PRIMARY KEY,slug TEXT UNIQUE,title TEXT,source TEXT,url TEXT,demand REAL,competition REAL,no_capital REAL,monetization REAL,score REAL,status TEXT DEFAULT 'candidate',created_at TEXT,updated_at TEXT);
CREATE TABLE IF NOT EXISTS signals(id INTEGER PRIMARY KEY,niche_slug TEXT,kind TEXT,value REAL,detail TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS tests(id INTEGER PRIMARY KEY,slug TEXT UNIQUE,niche_slug TEXT,headline TEXT,pitch TEXT,created_at TEXT,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,test_slug TEXT,kind TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,agent TEXT,summary TEXT,created_at TEXT);
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY,day TEXT UNIQUE,body TEXT,created_at TEXT);
