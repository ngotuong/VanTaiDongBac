const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function builder(){
  const sandbox=vm.createContext({Date,APP_CONFIG:{year:'2026',timezone:'Asia/Ho_Chi_Minh'},FundLoanRepository:{},Utilities:{formatDate:(d,_tz,pattern)=>pattern.replace('yyyy',String(d.getFullYear())).replace('MM',String(d.getMonth()+1).padStart(2,'0')).replace('dd',String(d.getDate()).padStart(2,'0'))}});
  for(const f of ['NormalizationUtils.gs','FundLoanService.gs','FundService.gs'])vm.runInContext(fs.readFileSync(f,'utf8'),sandbox);
  return sandbox.FundService;
}
const dated=(date,fields)=>({dateObj:new Date(date+'T12:00:00+07:00'),date,dateText:date,month:date.slice(0,7),...fields});
function snapshot(){return {settings:{cashOpening:500000,bankOpening:250000,withdrawName:'Rút',depositName:'Nộp',loanIncomeName:'Khoản vay',loanStartDate:new Date('2026-01-01T00:00:00+07:00')},transactions:[
  dated('2026-01-20',{type:'Thu',category:'Thu',amount:1000}),dated('2026-05-05',{type:'Chi',category:'Chi',amount:300}),
  dated('2026-01-25',{type:'Thu',category:'Công nợ',amount:999,debt:'Có'}),dated('2026-01-26',{type:'Thu',category:'Cấn trừ',amount:500,offset:true})
],loans:[
  dated('2026-01-10',{code:'L1',partner:'A',type:'Vay',amount:10000,rowIndex:2}),dated('2026-01-20',{code:'L1',partner:'A',type:'Trả nợ',amount:2000,rowIndex:3}),
  dated('2026-01-21',{code:'L1',partner:'A',type:'Trả lãi',amount:1000,rowIndex:4}),dated('2026-01-22',{code:'L2',partner:'B',type:'Vay',amount:50000,nonFund:true,rowIndex:5}),
  dated('2026-05-06',{code:'L1',partner:'A',type:'Trả nợ',amount:3000,rowIndex:6})
]};}
const metric=(p,k)=>p.metrics.find(m=>m.key===k).value;
test('February–April empty periods preserve January cash/loan/interest carry-forward, without debt or nonFund cash',()=>{
  const b=builder(),s=snapshot(),before=JSON.stringify(s);
  for(const month of ['2026-02','2026-03','2026-04']){
    const p=b.getFundOverviewFromSnapshot({month},s);
    assert.equal(p.selectedMonth,month);assert.equal(metric(p,'openingBalance'),758000);assert.equal(metric(p,'closingBalance'),758000);
    assert.equal(metric(p,'periodIncome'),0);assert.equal(metric(p,'periodExpense'),0);
    const loans=b.getFundLoanOverviewFromSnapshot({month},s);
    assert.equal(metric(loans,'borrowed'),0);assert.equal(metric(loans,'principalPaid'),0);assert.equal(metric(loans,'interestPaid'),0);
    assert.equal(metric(loans,'outstanding'),58000,'nonFund loan remains debt; interest does not repay principal');
  }
  assert.equal(JSON.stringify(s),before,'pure month builds cannot mutate their shared source');
});
test('full-year range built from all12 month payloads preserves January and later repayments exactly',()=>{
  const b=builder(),s=snapshot(),months=Array.from({length:12},(_,i)=>b.getFundOverviewFromSnapshot({month:`2026-${String(i+1).padStart(2,'0')}`},s));
  const range=require('../server/services/fund-range-service').createFundRangeService().buildOverviewRange(months,'2026-01-01','2026-12-31');
  assert.equal(metric(range,'openingBalance'),750000);assert.equal(metric(range,'periodIncome'),11000);assert.equal(metric(range,'periodExpense'),6300);assert.equal(metric(range,'closingBalance'),754700);
  const loans=b.getFundLoanOverviewFromSnapshot({month:'2026-12'},s);assert.equal(metric(loans,'outstanding'),55000);
});
