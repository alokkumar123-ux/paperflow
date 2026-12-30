import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:paperflow_owner/main.dart';
import 'package:paperflow_owner/api.dart';

void main() {
  testWidgets('Owner login has email, password and sign-in controls', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Login(api: PaperFlowApi(), onLogin: () {}),
      ),
    );
    expect(find.text('Your print shop'), findsOneWidget);
    expect(find.text('Email address'), findsOneWidget);
    expect(find.text('Password'), findsOneWidget);
    await tester.tap(find.text('Sign in'));
    await tester.pump();
    expect(find.text('Enter your email and password.'), findsOneWidget);
  });
}
