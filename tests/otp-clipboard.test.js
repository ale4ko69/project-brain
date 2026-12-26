"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{clipboardOtp}=require("../demo/ui-login");
test("clipboard OTP only exact trimmed six ASCII digits; no extraction",()=>{assert.equal(clipboardOtp(" 123456\n"),"123456");for(const v of ["code 123456","1234567","12345","12 3456","１２３４５６","",null,123456])assert.equal(clipboardOtp(v),null);});